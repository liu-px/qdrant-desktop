//! Qdrant 的连接校验、认证和请求执行。桌面应用在切换页面时复用同一个会话。

use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use qdrant_client::Qdrant;
use reqwest::{Client, Method, StatusCode, header};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use url::Url;

pub mod cloud;
pub mod datasets;
pub mod formats;
pub mod api_schema;
mod interactive;
pub mod snapshots;
pub mod transfer;

/// 可以在界面按语言显示的错误分类。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// 连接配置、请求路径、请求方法或 JSON 格式不合法。
    InvalidInput,
    /// 密钥无效或权限不足。
    Unauthorized,
    /// 服务端找不到请求的资源。
    NotFound,
    /// 排队、连接或读取响应超过时限。
    Timeout,
    /// 连接失败，或连接在获取完整响应前中断。
    Network,
    /// Qdrant 拒绝了请求。详情包含服务端原始信息。
    Server,
    /// 无法访问本地配置、凭据或文件。
    Local,
}

/// 传给桌面界面的错误，错误码用于翻译，详情用于排查。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    /// 界面用来查找翻译资源的分类码。
    pub code: ErrorCode,
    /// 面向排障的原始信息。请求头和密钥不会写入这里。
    pub detail: String,
    /// 已发出的变更请求未收到明确响应时为真，需要读取服务端状态核对。
    pub outcome_unknown: bool,
}

impl AppError {
    /// 建立带分类和排障信息的错误。调用方在请求已提交时另行标记结果待核对。
    pub fn new(code: ErrorCode, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
            outcome_unknown: false,
        }
    }

    /// 将传输错误归类。写请求在传输途中出错时，保留服务端可能已执行的语义。
    fn transport(error: reqwest::Error, mutation: bool) -> Self {
        let code = if error.is_timeout() {
            ErrorCode::Timeout
        } else {
            ErrorCode::Network
        };
        let mut result = Self::new(code, error.without_url().to_string());
        result.outcome_unknown = mutation;
        result
    }
}

/// 随连接保存在本机的侧栏标记，不参与数据库认证。
#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "lowercase")]
pub enum ConnectionIcon {
    /// 客户端内置图形的名称。
    Preset(String),
    /// 用户选择的一个 Unicode 表情，可含肤色或组合字符。
    Emoji(String),
    /// 客户端生成的 PNG 缩略图数据，无需依赖原图路径。
    Image(String),
}

/// 可持久化的连接资料。数据库密钥由桌面层单独保存。
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    /// 连接 UUID，由桌面层生成，用于凭据和会话索引。
    pub id: String,
    /// 侧栏中显示的连接名称。
    pub name: String,
    /// 省略时显示默认插头，兼容旧版保存的连接。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<ConnectionIcon>,
    /// REST 基础地址，例如 `http://localhost:6333`。可以带反向代理路径前缀。
    pub rest_url: String,
    /// gRPC 地址。为空时只建立 REST 客户端。
    pub grpc_url: String,
    /// 包含本地排队、发送请求和读取响应的时限，以毫秒为单位。
    pub timeout_ms: u64,
    /// 可选 PEM CA 证书，用于信任自建集群的 HTTPS 证书。
    pub ca_pem: String,
    /// 启用后，客户端拒绝从这条连接发起数据库变更。
    pub read_only: bool,
}

/// 指定一次 Qdrant REST 请求。JSON 使用原始文本以保留无符号 64 位 Point ID。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// REST 动词，例如 `GET` 或 `POST`。
    pub method: String,
    /// 相对于数据库基础地址的路径，可以附带查询参数。
    pub path: String,
    /// 可选 JSON 请求正文。
    pub body: Option<String>,
}

/// 服务端返回的原始 REST 响应，由界面决定以 JSON 或文本显示。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    /// HTTP 状态码。
    pub status: u16,
    /// 排队、请求执行和读取响应的总耗时，以毫秒为单位。
    pub elapsed_ms: u64,
    /// 响应原文。数字 ID 在这里尚未经过 JavaScript 数值转换。
    pub body: String,
}

/// 一个连接配置对应的长生命周期客户端，包含 REST 连接池和可选 gRPC 连接池。
pub struct Session {
    /// REST 连接池以及固定的认证和 TLS 配置。
    client: Client,
    /// 可复用的官方 gRPC SDK 实例。
    grpc: Option<Qdrant>,
    /// 健康检查发现配置的 gRPC 端点不可用后，普通读取使用 REST。
    grpc_ready: AtomicBool,
    /// 含反代前缀的 REST 基础 URL，目录形式以 `/` 结尾。
    base: Url,
    /// 排队与网络请求共享的总时限。
    timeout: Duration,
    /// 限制正在执行的交互请求数。
    concurrency: Semaphore,
    /// 客户端层的只读开关。
    read_only: bool,
}

impl Session {
    /// 校验配置并建立连接池。实际探测在 `health` 发起，失败按连接或认证分类。
    pub fn new(profile: &Profile, api_key: &str) -> Result<Self, AppError> {
        let mut base = endpoint(&profile.rest_url)?;
        if base.query().is_some() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "REST base URL contains a query",
            ));
        }
        let directory = format!("{}/", base.path().trim_end_matches('/'));
        base.set_path(&directory);
        if !(100..=300_000).contains(&profile.timeout_ms) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "timeoutMs must be in 100..=300000",
            ));
        }
        let timeout = Duration::from_millis(profile.timeout_ms);
        let mut headers = header::HeaderMap::new();
        if !api_key.is_empty() {
            let mut key = header::HeaderValue::from_str(api_key)
                .map_err(|_| AppError::new(ErrorCode::InvalidInput, "invalid API key format"))?;
            key.set_sensitive(true);
            headers.insert("api-key", key);
        }
        let mut http = Client::builder()
            .connect_timeout(timeout.min(Duration::from_secs(8)))
            .redirect(reqwest::redirect::Policy::none())
            .default_headers(headers);
        if !profile.ca_pem.trim().is_empty() {
            for certificate in reqwest::Certificate::from_pem_bundle(profile.ca_pem.as_bytes())
                .map_err(|err| AppError::new(ErrorCode::InvalidInput, err.to_string()))?
            {
                http = http.add_root_certificate(certificate);
            }
        }
        let client = http
            .build()
            .map_err(|err| AppError::transport(err, false))?;
        // 官方 SDK 连接构建器目前只使用它配置的信任根。自定义 CA 连接先走 REST。
        let grpc = if profile.grpc_url.trim().is_empty() {
            None
        } else {
            let uri = endpoint(&profile.grpc_url)?;
            if uri.path() != "/" || uri.query().is_some() {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "gRPC URL must be an origin",
                ));
            }
            if profile.ca_pem.trim().is_empty() {
                let mut builder = Qdrant::from_url(uri.as_str())
                    .skip_compatibility_check()
                    .connect_timeout(timeout.min(Duration::from_secs(8)))
                    .timeout(timeout)
                    .keep_alive_while_idle();
                if !api_key.is_empty() {
                    builder = builder.api_key(api_key);
                }
                Some(
                    builder
                        .build()
                        .map_err(|err| AppError::new(ErrorCode::InvalidInput, err.to_string()))?,
                )
            } else {
                None
            }
        };
        Ok(Self {
            client,
            grpc_ready: AtomicBool::new(grpc.is_some()),
            grpc,
            base,
            timeout,
            concurrency: Semaphore::new(12),
            read_only: profile.read_only,
        })
    }

    /// 读取服务版本并验证 REST 凭据。配置了 gRPC 时同时探测端点可用性。
    pub async fn health(&self) -> Result<serde_json::Value, AppError> {
        let rest_request = self.execute(Request {
            method: "GET".into(),
            path: "/".into(),
            body: None,
        });
        let grpc_probe = async {
            let Some(grpc) = &self.grpc else {
                return None;
            };
            Some(matches!(
                tokio::time::timeout(self.timeout, grpc.health_check()).await,
                Ok(Ok(_))
            ))
        };
        let authenticated = self.execute(Request {
            method: "GET".into(),
            path: "/collections".into(),
            body: None,
        });
        let (rest, grpc, authenticated) = tokio::join!(rest_request, grpc_probe, authenticated);
        if let Some(ready) = grpc {
            self.grpc_ready.store(ready, Ordering::Relaxed);
        }
        let rest = rest?;
        authenticated?;
        let server: serde_json::Value = serde_json::from_str(&rest.body)
            .map_err(|_| AppError::new(ErrorCode::Server, "expected Qdrant server information"))?;
        let Some(version) = server.get("version").and_then(serde_json::Value::as_str) else {
            return Err(AppError::new(
                ErrorCode::Server,
                "response has no Qdrant version",
            ));
        };
        Ok(serde_json::json!({"version": version, "grpc": grpc, "elapsedMs": rest.elapsed_ms}))
    }

    /// 通过官方 gRPC SDK 列出集合。未配置 gRPC 时读取 REST 集合列表。
    pub async fn collections(&self) -> Result<Vec<String>, AppError> {
        if let Some(grpc) = self.ready_grpc()
            && let Ok(Ok(response)) =
                tokio::time::timeout(self.timeout, grpc.list_collections()).await
        {
            return Ok(response
                .collections
                .into_iter()
                .map(|item| item.name)
                .collect());
        }
        let response = self
            .execute(Request {
                method: "GET".into(),
                path: "/collections".into(),
                body: None,
            })
            .await?;
        let result: serde_json::Value = serde_json::from_str(&response.body)
            .map_err(|err| AppError::new(ErrorCode::Server, err.to_string()))?;
        let collections = result
            .pointer("/result/collections")
            .and_then(serde_json::Value::as_array)
            .ok_or_else(|| AppError::new(ErrorCode::Server, "response has no collection list"))?;
        Ok(collections
            .iter()
            .filter_map(|item| item.get("name")?.as_str().map(str::to_owned))
            .collect())
    }

    /// 返回当前可用的 gRPC 会话，连接测试失败时优先使用 REST。
    fn ready_grpc(&self) -> Option<&Qdrant> {
        self.grpc.as_ref().filter(|_| self.grpc_ready.load(Ordering::Relaxed))
    }

    /// 检查连接是否允许变更。导入任务在打开输入文件前先调用此方法。
    pub fn ensure_writable(&self) -> Result<(), AppError> {
        if self.read_only {
            return Err(AppError::new(
                ErrorCode::Unauthorized,
                "connection is read-only",
            ));
        }
        Ok(())
    }

    /// 按实际发送时的路径和权限规则识别控制台的只读 POST，无需向服务器发送请求。
    pub fn is_read_only_post(&self, path: &str) -> Result<bool, AppError> {
        let (_, relative) = self.request_url(path)?;
        Ok(read_request(&Method::POST, &relative))
    }

    /// 执行指定数据库的 REST 请求。应用不会自动重试变更请求。
    pub async fn execute(&self, request: Request) -> Result<Response, AppError> {
        self.execute_with_timeout(request, None).await
    }

    /// 为可预期的长查询指定单次总时限；仍计入排队时间并复用连接池及权限检查。
    pub async fn execute_with_timeout(&self, request: Request, timeout_ms: Option<u64>) -> Result<Response, AppError> {
        let timeout = match timeout_ms {
            Some(value) if (100..=300_000).contains(&value) => Duration::from_millis(value),
            Some(_) => return Err(AppError::new(ErrorCode::InvalidInput, "request timeout must be between 100 and 300000 ms")),
            None => self.timeout,
        };
        let method = Method::from_bytes(request.method.as_bytes())
            .map_err(|_| AppError::new(ErrorCode::InvalidInput, "invalid HTTP method"))?;
        if !matches!(
            method,
            Method::GET
                | Method::POST
                | Method::PUT
                | Method::PATCH
                | Method::DELETE
                | Method::HEAD
        ) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "unsupported HTTP method",
            ));
        }
        let (url, relative) = self.request_url(&request.path)?;
        let mutation = !read_request(&method, &relative);
        if mutation {
            self.ensure_writable()?;
        }
        let mut builder = self.client.request(method, url);
        if let Some(body) = request.body {
            serde_json::from_str::<serde_json::Value>(&body)
                .map_err(|err| AppError::new(ErrorCode::InvalidInput, err.to_string()))?;
            builder = builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(body);
        }

        let started = Instant::now();
        let _permit = tokio::time::timeout(timeout, self.concurrency.acquire())
            .await
            .map_err(|_| AppError::new(ErrorCode::Timeout, "request timed out in queue"))?
            .map_err(|_| AppError::new(ErrorCode::Local, "request queue closed"))?;
        let remaining = timeout.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return Err(AppError::new(
                ErrorCode::Timeout,
                "request timed out in queue",
            ));
        }
        let response = builder
            .timeout(remaining)
            .send()
            .await
            .map_err(|err| AppError::transport(err, mutation))?;
        let status = response.status();
        let body = response
            .text()
            .await
            .map_err(|err| AppError::transport(err, mutation))?;
        if !status.is_success() {
            let code = match status {
                StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => ErrorCode::Unauthorized,
                StatusCode::NOT_FOUND => ErrorCode::NotFound,
                StatusCode::REQUEST_TIMEOUT | StatusCode::GATEWAY_TIMEOUT => ErrorCode::Timeout,
                _ => ErrorCode::Server,
            };
            let detail = body.chars().take(4096).collect::<String>();
            let mut error = AppError::new(code, format!("HTTP {}: {detail}", status.as_u16()));
            error.outcome_unknown =
                mutation && (status.is_server_error() || code == ErrorCode::Timeout);
            return Err(error);
        }
        Ok(Response {
            status: status.as_u16(),
            elapsed_ms: started.elapsed().as_millis() as u64,
            body,
        })
    }

    /// 将请求限制在连接配置的源和反向代理前缀内，防止向其他地址发送数据库密钥。
    fn request_url(&self, path: &str) -> Result<(Url, String), AppError> {
        let Some(relative) = path.strip_prefix('/') else {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "API path must start with /",
            ));
        };
        if relative.starts_with('/')
            || relative.contains(['\\', '#'])
            || relative.chars().any(char::is_control)
        {
            return Err(AppError::new(ErrorCode::InvalidInput, "invalid API path"));
        }
        // `Url::join` 会把带冒号的首段识别为 scheme。追加 `./` 明确其相对路径语义。
        let url = self
            .base
            .join(&format!("./{relative}"))
            .map_err(|err| AppError::new(ErrorCode::InvalidInput, err.to_string()))?;
        let normalized = url
            .path()
            .strip_prefix(self.base.path())
            .filter(|_| url.origin() == self.base.origin())
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::InvalidInput,
                    "API path leaves the configured Qdrant base",
                )
            })?
            .to_owned();
        Ok((url, normalized))
    }
}

/// 解析 HTTP(S) 服务地址，拒绝会改变认证含义的用户信息和片段。
fn endpoint(input: &str) -> Result<Url, AppError> {
    let url = Url::parse(input.trim())
        .map_err(|err| AppError::new(ErrorCode::InvalidInput, err.to_string()))?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "expected an HTTP(S) URL without credentials",
        ));
    }
    Ok(url)
}

/// 判断请求是否为已知只读操作。POST 通过精确路径识别，未知操作按变更处理。
fn read_request(method: &Method, path: &str) -> bool {
    if *method == Method::GET || *method == Method::HEAD {
        return true;
    }
    if *method != Method::POST {
        return false;
    }
    let parts: Vec<_> = path.split('/').collect();
    matches!(
        parts.as_slice(),
        ["collections", _, "points"]
            | [
                "collections",
                _,
                "points",
                "scroll" | "count" | "query" | "search" | "recommend" | "discover"
            ]
            | ["collections", _, "facet"]
            | [
                "collections",
                _,
                "points",
                "query" | "search" | "recommend",
                "batch" | "groups"
            ]
            | ["collections", _, "points", "discover", "batch"]
            | [
                "collections",
                _,
                "points",
                "search",
                "matrix",
                "pairs" | "offsets"
            ]
    )
}
