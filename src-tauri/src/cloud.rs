//! Cloud 管理凭据独立于数据库连接凭据，按账户 UUID 读取。

use qdrant_core::{
    AppError, ErrorCode, Response,
    cloud::{CloudClient, CloudRequest},
};
use tauri::State;
use uuid::Uuid;

/// Windows 凭据管理器中 Cloud 管理密钥的用途名。
const CREDENTIAL_SERVICE: &str = "Qdrant Desktop Cloud Management";

/// 通过账户 UUID 保存管理密钥。空字符串表示移除已保存密钥。
#[tauri::command]
pub fn save_cloud_key(account: String, key: String) -> Result<(), AppError> {
    let account = Uuid::parse_str(&account)
        .map_err(|err| AppError::new(ErrorCode::InvalidInput, err.to_string()))?;
    crate::write_credential(CREDENTIAL_SERVICE, &account.to_string(), &key)
}

/// 向官方 Cloud 管理 API 发送请求。临时密钥只用于当前请求。
#[tauri::command]
pub async fn cloud_request(
    state: State<'_, CloudClient>,
    request: CloudRequest,
    temporary_key: Option<String>,
) -> Result<Response, AppError> {
    let key = match temporary_key {
        Some(value) => value,
        None => crate::read_credential(CREDENTIAL_SERVICE, &request.account.to_string())?,
    };
    state.execute(request, &key).await
}
