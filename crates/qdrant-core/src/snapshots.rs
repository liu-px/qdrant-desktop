//! 直接在本地文件与 Qdrant 节点之间传递快照。快照内容不经过桌面 IPC。

use std::{path::Path, time::Duration};

use reqwest::{Method, multipart};
use serde::Serialize;
use tokio::{
    fs::File,
    io::{AsyncWriteExt, BufWriter},
};
use tokio_util::io::ReaderStream;

use crate::{AppError, ErrorCode, Session, transfer::collection_route};

/// 单次快照上传或下载的最长时间。
const FILE_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// 完成的快照文件操作。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotResult {
    /// 成功处理的文件字节数。
    pub bytes: u64,
}

/// 下载指定节点上的集合快照。完整收到响应并同步磁盘后，才创建目标文件。
pub async fn download(
    session: &Session,
    collection: &str,
    snapshot: &str,
    destination: &Path,
) -> Result<SnapshotResult, AppError> {
    let destination_dir = destination
        .parent()
        .filter(|_| destination.is_absolute())
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::InvalidInput,
                "choose an absolute snapshot destination",
            )
        })?;
    if !snapshot.ends_with(".snapshot") || snapshot.contains(['/', '\\']) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "invalid snapshot name",
        ));
    }
    let name: String = url::form_urlencoded::byte_serialize(snapshot.as_bytes()).collect();
    let route = format!(
        "{}/snapshots/{}",
        collection_route(collection)?,
        name.replace('+', "%20")
    );
    let (url, _) = session.request_url(&route)?;
    let temp = tempfile::NamedTempFile::new_in(destination_dir).map_err(file_error)?;
    let mut writer = BufWriter::new(File::from_std(temp.reopen().map_err(file_error)?));
    let mut response = session
        .client
        .request(Method::GET, url)
        .timeout(FILE_TIMEOUT)
        .send()
        .await
        .map_err(|err| AppError::transport(err, false))?;
    if !response.status().is_success() {
        return Err(snapshot_error(response, false).await);
    }
    let mut bytes = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| AppError::transport(err, false))?
    {
        writer.write_all(&chunk).await.map_err(file_error)?;
        bytes += chunk.len() as u64;
    }
    writer.flush().await.map_err(file_error)?;
    writer.get_ref().sync_all().await.map_err(file_error)?;
    drop(writer);
    temp.persist_noclobber(destination).map_err(file_error)?;
    Ok(SnapshotResult { bytes })
}

/// 上传快照并等待节点应用。超时或网络中断后要通过目标集合核对是否已经恢复。
pub async fn upload(
    session: &Session,
    collection: &str,
    source: &Path,
    priority: &str,
    checksum: Option<&str>,
) -> Result<SnapshotResult, AppError> {
    session.ensure_writable()?;
    if !matches!(priority, "snapshot" | "replica" | "no_sync") {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "invalid snapshot priority",
        ));
    }
    let name = source
        .file_name()
        .and_then(|item| item.to_str())
        .filter(|name| name.ends_with(".snapshot") && source.is_absolute())
        .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "choose a local .snapshot file"))?;
    let file = File::open(source).await.map_err(file_error)?;
    let bytes = file.metadata().await.map_err(file_error)?.len();
    let part = multipart::Part::stream_with_length(
        reqwest::Body::wrap_stream(ReaderStream::new(file)),
        bytes,
    )
    .file_name(name.to_owned());
    let form = multipart::Form::new().part("snapshot", part);
    let route = format!("{}/snapshots/upload", collection_route(collection)?);
    let (mut url, _) = session.request_url(&route)?;
    {
        let mut query = url.query_pairs_mut();
        query
            .append_pair("wait", "true")
            .append_pair("priority", priority);
        if let Some(sum) = checksum.filter(|value| !value.is_empty()) {
            if sum.len() != 64 || !sum.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "expected a 64-digit SHA256 checksum",
                ));
            }
            query.append_pair("checksum", sum);
        }
    }
    let response = session
        .client
        .request(Method::POST, url)
        .timeout(FILE_TIMEOUT)
        .multipart(form)
        .send()
        .await
        .map_err(|err| AppError::transport(err, true))?;
    if !response.status().is_success() {
        return Err(snapshot_error(response, true).await);
    }
    let body = response
        .text()
        .await
        .map_err(|err| AppError::transport(err, true))?;
    let result = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .is_some_and(|value| value["result"] == true);
    if !result {
        let mut error = AppError::new(
            ErrorCode::Server,
            "Qdrant did not confirm snapshot recovery",
        );
        error.outcome_unknown = true;
        return Err(error);
    }
    Ok(SnapshotResult { bytes })
}

/// 为快照 API 错误保留状态码和限长的服务端信息。
async fn snapshot_error(response: reqwest::Response, mutation: bool) -> AppError {
    let status = response.status();
    let code = match status.as_u16() {
        401 | 403 => ErrorCode::Unauthorized,
        404 => ErrorCode::NotFound,
        408 | 504 => ErrorCode::Timeout,
        _ => ErrorCode::Server,
    };
    let body = response.text().await.unwrap_or_default();
    let detail: String = body.chars().take(4096).collect();
    let mut error = AppError::new(code, format!("HTTP {}: {detail}", status.as_u16()));
    error.outcome_unknown = mutation && (status.is_server_error() || code == ErrorCode::Timeout);
    error
}

/// 为快照文件操作保留系统错误。
fn file_error(error: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::Local, error.to_string())
}
