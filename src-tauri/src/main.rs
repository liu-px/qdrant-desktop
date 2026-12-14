//! 桌面进程管理连接和凭据，通过 Tauri 命令向界面开放数据库操作。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cloud;
mod jobs;
mod storage;
mod tokens;

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Arc,
};

use qdrant_core::{
    AppError, ErrorCode, Profile, Request, Response, Session,
    snapshots::{self, SnapshotResult},
};
use tauri::{Manager, State};
use tokio::sync::Mutex;
use uuid::Uuid;

/// 一个进程内的连接状态。保存连接和建立会话共用互斥锁，避免并发编辑使用旧密钥。
struct Connections {
    /// 连接和界面偏好共用的数据目录。
    storage: storage::ClientStorage,
    /// 按连接 UUID 缓存客户端。调用数据库时先克隆 Arc，再释放锁。
    sessions: Mutex<HashMap<String, Arc<Session>>>,
}

impl Connections {
    /// 读取已保存的配置。首次启动时，文件缺失表示清单为空。
    fn load(&self) -> Result<Vec<Profile>, AppError> {
        self.storage.access(storage::profiles)
    }

    /// 找出指定连接，并按需恢复会话。配置或凭据不可用时返回本地错误。
    async fn session(&self, id: &str) -> Result<Arc<Session>, AppError> {
        let mut sessions = self.sessions.lock().await;
        if let Some(session) = sessions.get(id) {
            return Ok(Arc::clone(session));
        }
        let profile = self
            .load()?
            .into_iter()
            .find(|item| item.id == id)
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "connection profile not found"))?;
        let session = Arc::new(Session::new(&profile, &read_key(id)?)?);
        sessions.insert(id.to_owned(), Arc::clone(&session));
        Ok(session)
    }
}

/// 向选择器返回连接清单。响应中不包含数据库密钥。
#[tauri::command]
async fn list_profiles(state: State<'_, Connections>) -> Result<Vec<Profile>, AppError> {
    let _guard = state.sessions.lock().await;
    state.load()
}

/// 保存或更新连接。`api_key` 为空值时沿用旧凭据，空字符串表示删除密钥。
#[tauri::command]
async fn save_profile(
    state: State<'_, Connections>,
    mut profile: Profile,
    api_key: Option<String>,
) -> Result<Profile, AppError> {
    let mut sessions = state.sessions.lock().await;
    state.storage.access(|dir| {
        let mut profiles = storage::profiles(dir)?;
        let existing = profiles.iter().position(|item| item.id == profile.id);
        if profile.id.is_empty() {
            profile.id = Uuid::new_v4().to_string();
        } else if existing.is_none() {
            return Err(AppError::new(
                ErrorCode::NotFound,
                "connection profile not found",
            ));
        }
        profile.name = profile.name.trim().to_owned();
        if profile.name.is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "connection name is required",
            ));
        }
        let previous_key = read_key(&profile.id)?;
        if let Some(index) = existing
            && api_key.is_none()
            && !previous_key.is_empty()
            && !same_endpoints(&profiles[index], &profile)
        {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "re-enter the API key after changing endpoints",
            ));
        }
        let session = Arc::new(Session::new(
            &profile,
            api_key.as_deref().unwrap_or(&previous_key),
        )?);
        if let Some(index) = existing {
            profiles[index] = profile.clone();
        } else {
            profiles.push(profile.clone());
        }
        if let Some(key) = api_key.as_deref() {
            write_key(&profile.id, key)?;
        }
        if let Err(err) = storage::save_profiles(dir, &profiles) {
            if api_key.is_some() {
                write_key(&profile.id, &previous_key)?;
            }
            return Err(err);
        }
        sessions.insert(profile.id.clone(), session);
        Ok(profile)
    })
}

/// 删除本地连接资料和凭据。已经发出的请求保留自己的会话引用并正常结束。
#[tauri::command]
async fn delete_profile(state: State<'_, Connections>, id: String) -> Result<(), AppError> {
    let mut sessions = state.sessions.lock().await;
    state.storage.access(|dir| {
        let mut profiles = storage::profiles(dir)?;
        let index = profiles
            .iter()
            .position(|item| item.id == id)
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "connection profile not found"))?;
        let previous_key = read_key(&id)?;
        profiles.remove(index);
        write_key(&id, "")?;
        if let Err(err) = storage::save_profiles(dir, &profiles) {
            write_key(&id, &previous_key)?;
            return Err(err);
        }
        sessions.remove(&id);
        Ok(())
    })
}

/// 测试当前表单参数。`api_key` 为空值时使用已有连接的凭据。
#[tauri::command]
async fn test_profile(
    profile: Profile,
    api_key: Option<String>,
    state: State<'_, Connections>,
) -> Result<serde_json::Value, AppError> {
    let session = {
        let _guard = state.sessions.lock().await;
        let key = match api_key {
            Some(value) => value,
            None if !profile.id.is_empty() => {
                let original = state
                    .load()?
                    .into_iter()
                    .find(|item| item.id == profile.id)
                    .ok_or_else(|| {
                        AppError::new(ErrorCode::NotFound, "connection profile not found")
                    })?;
                let key = read_key(&profile.id)?;
                if !key.is_empty() && !same_endpoints(&original, &profile) {
                    return Err(AppError::new(
                        ErrorCode::InvalidInput,
                        "re-enter the API key after changing endpoints",
                    ));
                }
                key
            }
            None => String::new(),
        };
        Session::new(&profile, &key)?
    };
    session.health().await
}

/// 判断已保存的数据库密钥是否仍发往原来的 REST 和 gRPC 地址。
fn same_endpoints(original: &Profile, edited: &Profile) -> bool {
    original.rest_url == edited.rest_url && original.grpc_url == edited.grpc_url
}

/// 使用已保存的连接探测服务端版本、请求耗时和 gRPC 状态。
#[tauri::command]
async fn connection_health(
    state: State<'_, Connections>,
    id: String,
) -> Result<serde_json::Value, AppError> {
    state.session(&id).await?.health().await
}

/// 读取指定数据库的 Collection 名称，界面按名称排序。
#[tauri::command]
async fn list_collections(
    state: State<'_, Connections>,
    id: String,
) -> Result<Vec<String>, AppError> {
    state.session(&id).await?.collections().await
}

/// 在指定数据库执行一次 REST 请求。写入失败时通过 `outcomeUnknown` 告知是否需要核对。
#[tauri::command]
async fn database_request(
    state: State<'_, Connections>,
    id: String,
    request: Request,
    timeout_ms: Option<u64>,
) -> Result<Response, AppError> {
    state.session(&id).await?.execute_with_timeout(request, timeout_ms).await
}

/// 供控制台在弹出确认前识别已知的只读 POST。实际执行时仍由会话检查权限。
#[tauri::command]
async fn is_read_only_post(state: State<'_, Connections>, id: String, path: String) -> Result<bool, AppError> {
    state.session(&id).await?.is_read_only_post(&path)
}

/// 用内置 Qdrant REST 请求模式检验调试表单，再交给当前实例执行。
#[tauri::command]
async fn validate_api_request(operation: String, body: Option<String>) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || qdrant_core::api_schema::validate(&operation, body.as_deref()))
        .await.map_err(local_error)?
}

/// 执行浏览或表单查询。JSON 中的高级参数仍由 REST 直接接收。
#[tauri::command]
async fn interactive_read(
    state: State<'_, Connections>,
    id: String,
    collection: String,
    action: String,
    body: String,
) -> Result<Response, AppError> {
    state
        .session(&id)
        .await?
        .interactive_read(&collection, &action, body)
        .await
}

/// 将连接所在节点的快照写入本地文件。目标存在时由后端拒绝覆盖。
#[tauri::command]
async fn download_snapshot(
    state: State<'_, Connections>,
    id: String,
    collection: String,
    name: String,
    path: PathBuf,
) -> Result<SnapshotResult, AppError> {
    snapshots::download(&*state.session(&id).await?, &collection, &name, &path).await
}

/// 上传本地快照并等待 Qdrant 应用，成功时返回上传的文件大小。
#[tauri::command]
async fn upload_snapshot(
    state: State<'_, Connections>,
    id: String,
    collection: String,
    path: PathBuf,
    priority: String,
    checksum: Option<String>,
) -> Result<SnapshotResult, AppError> {
    snapshots::upload(
        &*state.session(&id).await?,
        &collection,
        &path,
        &priority,
        checksum.as_deref(),
    )
    .await
}

/// 查询系统凭据。缺少条目表示连接未设置 API Key。
#[cfg(windows)]
fn read_key(id: &str) -> Result<String, AppError> {
    read_credential("Qdrant Desktop Database", id)
}

/// 按凭据用途查询 Windows 凭据，数据库和 Cloud 管理密钥分别存储。
#[cfg(windows)]
fn read_credential(service: &str, id: &str) -> Result<String, AppError> {
    let entry = keyring::Entry::new(service, id).map_err(local_error)?;
    match entry.get_password() {
        Ok(value) => Ok(value),
        Err(keyring::Error::NoEntry) => Ok(String::new()),
        Err(err) => Err(local_error(err)),
    }
}

/// 新建或替换 Windows 凭据。传入空值时移除该条目。
#[cfg(windows)]
fn write_key(id: &str, value: &str) -> Result<(), AppError> {
    write_credential("Qdrant Desktop Database", id, value)
}

/// 按用途写入或清除 Windows 凭据。
#[cfg(windows)]
fn write_credential(service: &str, id: &str, value: &str) -> Result<(), AppError> {
    let entry = keyring::Entry::new(service, id).map_err(local_error)?;
    if value.is_empty() {
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(local_error(err)),
        }
    } else {
        entry.set_password(value).map_err(local_error)
    }
}

/// 非 Windows 构建可检验桌面集成，但仅恢复无密钥的连接。
#[cfg(not(windows))]
fn read_key(_id: &str) -> Result<String, AppError> {
    Ok(String::new())
}

/// 非 Windows 构建在保存密钥时返回明确错误。
#[cfg(not(windows))]
fn write_key(_id: &str, value: &str) -> Result<(), AppError> {
    if value.is_empty() {
        Ok(())
    } else {
        Err(AppError::new(
            ErrorCode::Local,
            "secure credential storage requires Windows",
        ))
    }
}

/// 非 Windows 测试环境没有持久化系统密钥。
#[cfg(not(windows))]
fn read_credential(_service: &str, id: &str) -> Result<String, AppError> {
    read_key(id)
}

/// 非 Windows 测试环境复用凭据保存的报错说明。
#[cfg(not(windows))]
fn write_credential(_service: &str, id: &str, value: &str) -> Result<(), AppError> {
    write_key(id, value)
}

/// 为本地文件和凭据错误加上统一分类，便于界面翻译。
fn local_error(error: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::Local, error.to_string())
}

/// 读取公开的官方快照目录，调用时不使用当前数据库连接的凭据。
#[tauri::command]
async fn official_dataset_manifest() -> Result<Response, AppError> {
    qdrant_core::datasets::official_manifest().await
}

/// 注册桌面命令并启动主窗口。
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(jobs::Jobs::default())
        .manage(
            qdrant_core::cloud::CloudClient::new()
                .expect("could not initialize Qdrant Cloud client"),
        )
        .setup(|app| {
            app.manage(Connections {
                storage: storage::ClientStorage { default_directory: app.path().app_config_dir()? },
                sessions: Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_profiles,
            storage::client_data_location,
            storage::change_client_data_location,
            storage::load_client_preferences,
            storage::update_client_preferences,
            official_dataset_manifest,
            tokens::issue_token,
            save_profile,
            delete_profile,
            test_profile,
            connection_health,
            list_collections,
            database_request,
            validate_api_request,
            is_read_only_post,
            interactive_read,
            download_snapshot,
            upload_snapshot,
            jobs::pick_transfer_file,
            jobs::preview_transfer_file,
            jobs::pick_snapshot_file,
            jobs::start_transfer,
            jobs::list_transfers,
            jobs::cancel_transfer,
            cloud::save_cloud_key,
            cloud::cloud_request
        ])
        .run(tauri::generate_context!())
        .expect("could not start Qdrant Desktop");
}
