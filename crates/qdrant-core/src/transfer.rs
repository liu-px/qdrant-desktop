//! JSONL 与实例间数据传输。所有中间数据按批处理，失败批次保留原始位置。

use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

use serde::Serialize;
use serde_json::{Value, json};
use tokio::{
    fs::File,
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, BufWriter},
};

use crate::{AppError, ErrorCode, Request, Session};

/// 一批最多送入 Qdrant 的点数。
const POINTS_PER_BATCH: usize = 128;
/// 一条输入记录和单批点正文的字节上限。
const BATCH_BYTES: usize = 4 * 1024 * 1024;

/// 一条需人工检查的输入记录或写入区间。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferIssue {
    /// 输入第一行或复制任务中的第一条记录，从 1 开始。
    pub first: u64,
    /// 输入最后一行或复制任务中的最后一条记录。
    pub last: u64,
    /// 已送达的状态不明确，需要查询目标数据库。
    pub outcome_unknown: bool,
    /// 解析或写入失败的技术信息。
    pub detail: String,
}

/// 即使页面被关闭也能继续更新的任务进度。
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    /// 已读取的源记录数，包括解析失败记录。
    pub read: u64,
    /// 已写入且确认成功的记录数。
    pub written: u64,
    /// 解析失败或服务端拒绝的记录数。
    pub failed: u64,
    /// 已发出且需读回确认的记录数。
    pub uncertain: u64,
    /// 最多 100 条可供界面展示的错误区间。
    pub issues: Vec<TransferIssue>,
}

/// 逐行解析 JSONL Point 文档。行号从 1 开始，导入取消后不会继续提交新批次。
pub async fn import_jsonl(
    session: &Session,
    collection: &str,
    path: &Path,
    cancelled: &AtomicBool,
    notify: impl Fn(&TransferProgress),
) -> Result<TransferProgress, AppError> {
    session.ensure_writable()?;
    let config = collection_config(session, &collection_route(collection)?).await?;
    let mut reader = BufReader::new(File::open(path).await.map_err(local)?);
    let route = format!("{}/points?wait=true", collection_route(collection)?);
    let mut status = TransferProgress::default();
    let mut batch = Vec::with_capacity(POINTS_PER_BATCH);
    let mut line = Vec::new();
    let mut line_number = 0;
    let mut bytes = 0;

    loop {
        if cancelled.load(Ordering::Relaxed) {
            break;
        }
        line.clear();
        // read_until 单独使用会为整行分配内存，使用 take 防止超长行把客户端撑满。
        let len = (&mut reader)
            .take((BATCH_BYTES + 1) as u64)
            .read_until(b'\n', &mut line)
            .await
            .map_err(local)?;
        if len == 0 {
            break;
        }
        line_number += 1;
        if len <= BATCH_BYTES && line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        status.read += 1;
        let value = if len > BATCH_BYTES {
            if !line.ends_with(b"\n") {
                skip_line(&mut reader).await?;
            }
            Err("record exceeds 4 MiB".to_owned())
        } else {
            serde_json::from_slice(&line)
                .map_err(|err| err.to_string())
                .and_then(|point| validate_point(point, &config))
        };
        match value {
            Ok(point) => {
                if batch.len() == POINTS_PER_BATCH
                    || (!batch.is_empty() && bytes + len > BATCH_BYTES)
                {
                    if cancelled.load(Ordering::Relaxed) {
                        break;
                    }
                    write_batch(session, &route, &mut batch, &mut status).await;
                    notify(&status);
                    bytes = 0;
                }
                batch.push((line_number, point));
                bytes += len;
            }
            Err(detail) => {
                status.failed += 1;
                record_issue(&mut status, line_number, line_number, false, detail);
                if status.read.is_multiple_of(128) {
                    notify(&status);
                }
            }
        }
    }
    if !batch.is_empty() && !cancelled.load(Ordering::Relaxed) {
        write_batch(session, &route, &mut batch, &mut status).await;
    }
    notify(&status);
    Ok(status)
}

/// 丢弃一条超限记录的剩余字节，以固定缓冲区读到换行或文件末尾。
async fn skip_line(reader: &mut BufReader<File>) -> Result<(), AppError> {
    loop {
        let buffer = reader.fill_buf().await.map_err(local)?;
        if buffer.is_empty() {
            return Ok(());
        }
        let newline = buffer.iter().position(|byte| *byte == b'\n');
        let count = newline.map_or(buffer.len(), |index| index + 1);
        reader.consume(count);
        if newline.is_some() {
            return Ok(());
        }
    }
}

/// 导出为一行一个 Point 的 JSONL 文件。成功时才创建目标文件，已有目标会保留。
pub async fn export_jsonl(
    session: &Session,
    collection: &str,
    path: &Path,
    filter: Option<Value>,
    cancelled: &AtomicBool,
    notify: impl Fn(&TransferProgress),
) -> Result<TransferProgress, AppError> {
    let directory = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or_else(|| {
            AppError::new(ErrorCode::InvalidInput, "export path must have a directory")
        })?;
    let temp = tempfile::NamedTempFile::new_in(directory).map_err(local)?;
    let mut writer = BufWriter::new(File::from_std(temp.reopen().map_err(local)?));
    let route = format!("{}/points/scroll", collection_route(collection)?);
    let mut status = TransferProgress::default();
    let mut offset = Value::Null;
    loop {
        if cancelled.load(Ordering::Relaxed) {
            return Ok(status);
        }
        let (points, next) = read_page(session, &route, &offset, filter.as_ref()).await?;
        status.read += points.len() as u64;
        for point in points {
            let mut line = serde_json::to_vec(&point).map_err(local)?;
            line.push(b'\n');
            writer.write_all(&line).await.map_err(local)?;
        }
        status.written = status.read;
        notify(&status);
        if next.is_null() {
            break;
        }
        offset = next;
    }
    writer.flush().await.map_err(local)?;
    writer.get_ref().sync_all().await.map_err(local)?;
    drop(writer);
    if !cancelled.load(Ordering::Relaxed) {
        temp.persist_noclobber(path).map_err(local)?;
    }
    Ok(status)
}

/// 逐页从源实例读取 Points，并写入另一个已建好的兼容 Collection。
pub async fn copy_points(
    source: &Session,
    source_collection: &str,
    target: &Session,
    target_collection: &str,
    filter: Option<Value>,
    cancelled: &AtomicBool,
    notify: impl Fn(&TransferProgress),
) -> Result<TransferProgress, AppError> {
    target.ensure_writable()?;
    let source_route = collection_route(source_collection)?;
    let target_route = collection_route(target_collection)?;
    let source_info = collection_config(source, &source_route).await?;
    let target_info = collection_config(target, &target_route).await?;
    if source_info.get("vectors") != target_info.get("vectors")
        || source_info.get("sparse_vectors") != target_info.get("sparse_vectors")
    {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "source and destination vector configurations differ",
        ));
    }
    let scroll = format!("{source_route}/points/scroll");
    let upsert = format!("{target_route}/points?wait=true");
    let mut status = TransferProgress::default();
    let mut offset = Value::Null;
    while !cancelled.load(Ordering::Relaxed) {
        let (points, next) = read_page(source, &scroll, &offset, filter.as_ref()).await?;
        let mut batch = Vec::new();
        let mut bytes = 0;
        for point in points {
            if cancelled.load(Ordering::Relaxed) {
                break;
            }
            status.read += 1;
            let len = point.to_string().len().saturating_add(1);
            if len > BATCH_BYTES {
                status.failed += 1;
                let item = status.read;
                record_issue(
                    &mut status,
                    item,
                    item,
                    false,
                    "record exceeds 4 MiB".into(),
                );
                continue;
            }
            if !batch.is_empty() && bytes + len > BATCH_BYTES {
                write_batch(target, &upsert, &mut batch, &mut status).await;
                notify(&status);
                bytes = 0;
                if cancelled.load(Ordering::Relaxed) {
                    break;
                }
            }
            bytes += len;
            batch.push((status.read, point));
        }
        if !batch.is_empty() && !cancelled.load(Ordering::Relaxed) {
            write_batch(target, &upsert, &mut batch, &mut status).await;
        }
        notify(&status);
        if next.is_null() {
            break;
        }
        offset = next;
    }
    Ok(status)
}

/// 用源集合的向量、存储和索引配置建立一个新集合，再由复制任务送入数据。
pub async fn create_copy_target(
    source: &Session, source_collection: &str, target: &Session, target_collection: &str,
) -> Result<(), AppError> {
    target.ensure_writable()?;
    let source_route = collection_route(source_collection)?;
    let target_route = collection_route(target_collection)?;
    let response = source.execute(Request { method: "GET".into(), path: source_route, body: None }).await?;
    let info: Value = serde_json::from_str(&response.body).map_err(server)?;
    let config = &info["result"]["config"];
    let params = &config["params"];
    if params["sharding_method"] == "custom" {
        return Err(AppError::new(ErrorCode::InvalidInput, "automatic cloning requires an auto-sharded source"));
    }
    let mut create = serde_json::Map::new();
    for name in ["vectors", "sparse_vectors", "on_disk_payload", "payload", "id_tracker", "shard_number", "sharding_method", "replication_factor", "write_consistency_factor"] {
        if let Some(value) = params.get(name).filter(|value| !value.is_null()) {
            create.insert(name.into(), value.clone());
        }
    }
    for (source, dest) in [("hnsw_config", "hnsw_config"), ("optimizer_config", "optimizers_config"), ("wal_config", "wal_config"), ("quantization_config", "quantization_config"), ("strict_mode_config", "strict_mode_config"), ("metadata", "metadata")] {
        if let Some(value) = config.get(source).filter(|value| !value.is_null()) {
            create.insert(dest.into(), value.clone());
        }
    }
    let response = target.execute(Request { method: "PUT".into(), path: target_route.clone(), body: Some(Value::Object(create).to_string()) }).await?;
    let created: Value = serde_json::from_str(&response.body).map_err(server)?;
    if created["result"] != true { return Err(server("Qdrant did not confirm collection creation")); }
    if let Some(indexes) = info["result"]["payload_schema"].as_object() {
        for (field, index) in indexes {
            let Some(dtype) = index["data_type"].as_str() else { continue; };
            let schema = index.get("params").filter(|value| !value.is_null()).cloned().unwrap_or_else(|| json!(dtype));
            target.execute(Request {
                method: "PUT".into(), path: format!("{target_route}/index?wait=true"),
                body: Some(json!({"field_name": field, "field_schema": schema}).to_string()),
            }).await?;
        }
    }
    Ok(())
}

/// 验证 Point 文档具备 ID 和向量，具体向量维度和模式由目标服务验证。
fn validate_point(point: Value, config: &Value) -> Result<Value, String> {
    if !point
        .get("id")
        .is_some_and(|id| id.is_u64() || id.is_string())
        || point.get("vector").is_none()
    {
        return Err(point["error"].as_str().unwrap_or("expected a Point object containing id and vector").into());
    }
    let vectors = &config["vectors"];
    let point_vector = &point["vector"];
    if let Some(dimension) = vectors["size"].as_u64() {
        validate_dimension(point_vector, dimension, "default")?;
    }
    if let Some(named) = point_vector.as_object() {
        for (name, vector) in named {
            if let Some(dimension) = vectors[name]["size"].as_u64() {
                validate_dimension(vector, dimension, name)?;
            }
        }
    }
    Ok(point)
}

/// 检验数组中每个稠密向量的宽度。稀疏和服务端推理对象由 Qdrant 校验。
fn validate_dimension(vector: &Value, expected: u64, name: &str) -> Result<(), String> {
    if let Some(values) = vector.as_array() {
        if values.first().is_some_and(Value::is_array) {
            for row in values { validate_dimension(row, expected, name)?; }
        } else if values.len() as u64 != expected {
            return Err(format!("vector {name} expects dimension {expected}, got {}", values.len()));
        }
    }
    Ok(())
}

/// 将集合名限制在单个 URL 路径段。
pub(crate) fn collection_route(collection: &str) -> Result<String, AppError> {
    if collection.trim().is_empty() || matches!(collection, "." | "..") {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "invalid collection name",
        ));
    }
    let encoded: String = url::form_urlencoded::byte_serialize(collection.as_bytes()).collect();
    Ok(format!("/collections/{}", encoded.replace('+', "%20")))
}

/// 查询集合向量配置，用于在复制前验证源和目标。
async fn collection_config(session: &Session, route: &str) -> Result<Value, AppError> {
    let response = session
        .execute(Request {
            method: "GET".into(),
            path: route.into(),
            body: None,
        })
        .await?;
    let value: Value = serde_json::from_str(&response.body).map_err(server)?;
    value
        .pointer("/result/config/params")
        .cloned()
        .ok_or_else(|| server("collection configuration missing"))
}

/// 加载服务端游标页，同时选择 payload 和向量以便重新导入。
async fn read_page(
    session: &Session,
    route: &str,
    offset: &Value,
    filter: Option<&Value>,
) -> Result<(Vec<Value>, Value), AppError> {
    let mut body = json!({ "limit": POINTS_PER_BATCH, "with_payload": true, "with_vector": true });
    if !offset.is_null() {
        body["offset"] = offset.clone();
    }
    if let Some(filter) = filter {
        body["filter"] = filter.clone();
    }
    let response = session
        .execute(Request {
            method: "POST".into(),
            path: route.into(),
            body: Some(body.to_string()),
        })
        .await?;
    let mut value: Value = serde_json::from_str(&response.body).map_err(server)?;
    let points = value
        .pointer_mut("/result/points")
        .and_then(Value::as_array_mut)
        .map(std::mem::take)
        .ok_or_else(|| server("scroll response has no point array"))?;
    let next = value
        .pointer_mut("/result/next_page_offset")
        .map(Value::take)
        .unwrap_or_default();
    if &next == offset && !next.is_null() {
        return Err(server("scroll cursor did not advance"));
    }
    Ok((points, next))
}

/// 写入当前批次并等待 Qdrant 完成。失败批次不会自动重试。
async fn write_batch(
    session: &Session,
    route: &str,
    batch: &mut Vec<(u64, Value)>,
    status: &mut TransferProgress,
) {
    let first = batch.first().expect("at least one item").0;
    let last = batch.last().expect("at least one item").0;
    let count = batch.len() as u64;
    let points: Vec<Value> = batch.drain(..).map(|(_, point)| point).collect();
    let response = session
        .execute(Request {
            method: "PUT".into(),
            path: route.into(),
            body: Some(json!({"points": points}).to_string()),
        })
        .await;
    match response {
        Ok(response) => {
            let completed = serde_json::from_str::<Value>(&response.body)
                .ok()
                .and_then(|value| {
                    value
                        .pointer("/result/status")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                })
                .is_some_and(|status| status == "completed");
            if completed {
                status.written += count;
            } else {
                status.uncertain += count;
                record_issue(
                    status,
                    first,
                    last,
                    true,
                    "Qdrant did not report the batch as completed".into(),
                );
            }
        }
        Err(error) => {
            if error.outcome_unknown {
                status.uncertain += count;
            } else {
                status.failed += count;
            }
            record_issue(status, first, last, error.outcome_unknown, error.detail);
        }
    }
}

/// 保留前 100 条排障记录，任务继续统计后续失败数量。
fn record_issue(
    status: &mut TransferProgress,
    first: u64,
    last: u64,
    outcome_unknown: bool,
    detail: String,
) {
    if status.issues.len() < 100 {
        status.issues.push(TransferIssue {
            first,
            last,
            outcome_unknown,
            detail,
        });
    }
}

/// 把文件操作错误转换为可翻译的本地错误。
fn local(error: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::Local, error.to_string())
}

/// 把非预期的 Qdrant 响应转换为服务端错误。
fn server(error: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::Server, error.to_string())
}
