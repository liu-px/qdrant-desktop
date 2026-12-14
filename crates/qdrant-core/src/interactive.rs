//! 用官方 SDK 执行常用读取。带高级参数的请求继续走原始 REST API。

use std::{collections::HashMap, future::Future, time::Instant};

use qdrant_client::{
    QdrantError,
    qdrant::{
        PointId, Query, QueryPointsBuilder, ScrollPointsBuilder, Value as GrpcValue,
        point_id::PointIdOptions,
    },
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{AppError, ErrorCode, Request, Response, Session};

/// 可无损转换为 gRPC 的通用 Scroll 参数。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Scroll {
    /// 已读取页返回的下一个数字或 UUID 游标。
    offset: Option<Id>,
    /// 当前请求最多返回的点数。
    limit: u32,
    /// 是否返回完整 Payload。
    with_payload: bool,
    /// 设为 true 时仍通过 REST 读取原始向量。
    with_vector: bool,
}

/// 可直接使用 SDK 的近邻查询参数。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Nearest {
    /// 稠密向量或 Point ID。
    query: Input,
    /// 指定命名向量，缺省使用默认向量。
    using: Option<String>,
    /// 返回多少近邻。
    limit: u64,
    /// 是否返回完整 Payload。
    with_payload: bool,
    /// 设为 true 时仍通过 REST 读取原始向量。
    with_vector: bool,
}

/// 通用近邻查询接收的输入。
#[derive(Deserialize)]
#[serde(untagged)]
enum Input {
    /// 已存入 Qdrant 的原有 Point。
    Point(Id),
    /// 要查找的稠密向量。
    Dense(Vec<f32>),
}

/// 保持 64 位语义的 Point ID。
#[derive(Deserialize)]
#[serde(untagged)]
enum Id {
    /// 无符号 64 位 Point ID。
    Number(u64),
    /// UUID 形式的 Point ID，由 Qdrant 校验。
    Uuid(String),
}

impl From<Id> for PointId {
    /// 转成 SDK 的数字或 UUID 字段。
    fn from(id: Id) -> Self {
        match id {
            Id::Number(id) => Self::from(id),
            Id::Uuid(id) => Self::from(id),
        }
    }
}

impl Session {
    /// 浏览和表单查询优先使用 gRPC。包含高级参数或无 gRPC 客户端时使用 REST。
    pub async fn interactive_read(
        &self,
        collection: &str,
        action: &str,
        body: String,
    ) -> Result<Response, AppError> {
        if !matches!(action, "scroll" | "query") {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "expected scroll or query",
            ));
        }
        let path = format!(
            "{}/points/{action}",
            crate::transfer::collection_route(collection)?
        );
        if let Some(grpc) = self.ready_grpc() {
            if action == "scroll"
                && let Ok(args) = serde_json::from_str::<Scroll>(&body)
                && !args.with_vector
            {
                let mut builder = ScrollPointsBuilder::new(collection)
                    .limit(args.limit)
                    .with_payload(args.with_payload)
                    .with_vectors(false);
                if let Some(offset) = args.offset {
                    builder = builder.offset(PointId::from(offset));
                }
                let (result, elapsed_ms) = self.grpc_read(grpc.scroll(builder)).await?;
                let points: Vec<_> = result.result.into_iter()
                    .map(|point| json!({"id": id_json(point.id), "payload": payload_json(point.payload)}))
                    .collect();
                let next = id_json(result.next_page_offset);
                let body = json!({"result": {"points": points, "next_page_offset": next}, "time": result.time, "status": "ok"});
                return Ok(Response {
                    status: 200,
                    elapsed_ms,
                    body: body.to_string(),
                });
            }
            if action == "query"
                && let Ok(args) = serde_json::from_str::<Nearest>(&body)
                && !args.with_vector
            {
                let query = match args.query {
                    Input::Point(id) => Query::from(PointId::from(id)),
                    Input::Dense(vector) if vector.iter().all(|value| value.is_finite()) => {
                        Query::from(vector)
                    }
                    Input::Dense(_) => {
                        return Err(AppError::new(
                            ErrorCode::InvalidInput,
                            "vector must contain finite numbers",
                        ));
                    }
                };
                let mut builder = QueryPointsBuilder::new(collection)
                    .query(query)
                    .limit(args.limit)
                    .with_payload(args.with_payload)
                    .with_vectors(false);
                if let Some(using) = args.using {
                    builder = builder.using(using);
                }
                let (result, elapsed_ms) = self.grpc_read(grpc.query(builder)).await?;
                let points: Vec<_> = result.result.into_iter()
                    .map(|point| json!({"id": id_json(point.id), "payload": payload_json(point.payload), "score": point.score, "version": point.version}))
                    .collect();
                let body =
                    json!({"result": {"points": points}, "time": result.time, "status": "ok"});
                return Ok(Response {
                    status: 200,
                    elapsed_ms,
                    body: body.to_string(),
                });
            }
        }
        self.execute(Request {
            method: "POST".into(),
            path,
            body: Some(body),
        })
        .await
    }

    /// 把本地排队和 SDK 请求纳入同一个超时，并与 REST 共用交互并发容量。
    async fn grpc_read<T>(
        &self,
        work: impl Future<Output = Result<T, QdrantError>>,
    ) -> Result<(T, u64), AppError> {
        let started = Instant::now();
        let result = tokio::time::timeout(self.timeout, async {
            let _permit = self
                .concurrency
                .acquire()
                .await
                .map_err(|_| AppError::new(ErrorCode::Local, "request queue closed"))?;
            work.await.map_err(grpc_error)
        })
        .await
        .map_err(|_| AppError::new(ErrorCode::Timeout, "gRPC request timed out"))??;
        Ok((result, started.elapsed().as_millis() as u64))
    }
}

/// 将 SDK Point ID 转成对应类型的 JSON 值。未返回游标时输出 null。
fn id_json(id: Option<PointId>) -> Value {
    match id.and_then(|id| id.point_id_options) {
        Some(PointIdOptions::Num(value)) => json!(value),
        Some(PointIdOptions::Uuid(value)) => json!(value),
        None => Value::Null,
    }
}

/// 将 Protobuf Payload 转为 JSON 对象，保留整数和列表。
fn payload_json(payload: HashMap<String, GrpcValue>) -> Value {
    Value::Object(
        payload
            .into_iter()
            .map(|(name, value)| (name, value.into_json()))
            .collect(),
    )
}

/// 只返回 gRPC 状态和文本，避免携带响应认证元数据。
fn grpc_error(error: QdrantError) -> AppError {
    match error {
        QdrantError::ResponseError { status }
        | QdrantError::ResourceExhaustedError { status, .. } => {
            let code = match status.code() {
                tonic::Code::Unauthenticated | tonic::Code::PermissionDenied => {
                    ErrorCode::Unauthorized
                }
                tonic::Code::InvalidArgument => ErrorCode::InvalidInput,
                tonic::Code::NotFound => ErrorCode::NotFound,
                tonic::Code::DeadlineExceeded => ErrorCode::Timeout,
                tonic::Code::Unavailable => ErrorCode::Network,
                _ => ErrorCode::Server,
            };
            AppError::new(code, format!("{:?}: {}", status.code(), status.message()))
        }
        error => AppError::new(ErrorCode::Network, error.to_string()),
    }
}
