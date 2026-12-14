//! 官方示例目录从固定公共地址读取，不附带数据库或 Cloud 凭据。

use std::time::{Duration, Instant};

use reqwest::{Client, redirect::Policy};

use crate::{AppError, ErrorCode, Response};

/// 与官方 Web UI 使用相同的 Qdrant 1.20 数据集目录。
const MANIFEST_URL: &str = "https://snapshots.qdrant.io/manifest-v1.20.0.json";

/// 目录体积上限；防止错误页面或异常响应无限占用内存。
const MANIFEST_MAX_BYTES: usize = 1_048_576;

/// 读取并检查目录结构，使用独立且无凭据的客户端。
pub async fn official_manifest() -> Result<Response, AppError> {
    let http = Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(30))
        .redirect(Policy::none())
        .build()
        .map_err(|error| AppError::transport(error, false))?;
    let started = Instant::now();
    let mut response = http.get(MANIFEST_URL).send().await
        .map_err(|error| AppError::transport(error, false))?;
    let status = response.status();
    if !status.is_success() {
        return Err(AppError::new(ErrorCode::Server, format!("Dataset manifest: HTTP {}", status.as_u16())));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| AppError::transport(error, false))? {
        if bytes.len() + chunk.len() > MANIFEST_MAX_BYTES {
            return Err(AppError::new(ErrorCode::InvalidInput, "Dataset manifest exceeds 1 MiB"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let body = String::from_utf8(bytes).map_err(|error| AppError::new(ErrorCode::Server, error.to_string()))?;
    let value: serde_json::Value = serde_json::from_str(&body)
        .map_err(|error| AppError::new(ErrorCode::Server, error.to_string()))?;
    if !value.is_array() {
        return Err(AppError::new(ErrorCode::Server, "Dataset manifest must be an array"));
    }
    Ok(Response { status: status.as_u16(), elapsed_ms: started.elapsed().as_millis() as u64, body })
}
