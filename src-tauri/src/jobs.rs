//! 桌面端文件任务的生命周期。任务由 Rust 运行，页面只轮询显示状态。

use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use qdrant_core::{
    AppError, ErrorCode, Session,
    formats::{self, FieldMapping, Format},
    transfer::{TransferProgress, copy_points, create_copy_target, export_jsonl, import_jsonl},
};
use serde::{Deserialize, Serialize};
use tauri::State;
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

use crate::{Connections, local_error};

/// 由用户选择的文件传输操作。
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferKind {
    /// 读取本地数据文件，并写入指定集合。
    Import,
    /// 从集合读取并写入本地文件。
    Export,
    /// 从源集合读取并写入另一个兼容集合。
    Copy,
}

/// 启动后台任务所需的连接、集合及文件选项。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferRequest {
    /// 决定任务方向。
    kind: TransferKind,
    /// 导入的目标连接，或导出、迁移的源连接 UUID。
    connection_id: String,
    /// 上述连接中的集合名称。
    collection: String,
    /// 导入或导出的本地文件绝对路径。
    file: Option<PathBuf>,
    /// 用户为文件选择的格式。
    #[serde(default)]
    format: Format,
    /// CSV 和 Parquet 的导入映射。
    #[serde(default)]
    mapping: FieldMapping,
    /// 迁移的目标连接 UUID。
    target_id: Option<String>,
    /// 迁移目标的集合名称。
    target_collection: Option<String>,
    /// 创建带原集合配置的新目标，然后复制数据。
    #[serde(default)]
    create_target: bool,
    /// 导出或迁移时可选的 Qdrant 过滤 JSON。
    filter: Option<String>,
}

/// 任务当前对用户可见的状态。
#[derive(Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum JobStatus {
    /// 任务还在读取或写入。
    Running,
    /// 正在等待已提交批次结束。
    Cancelling,
    /// 任务完成，且所有待处理记录都已确认。
    Completed,
    /// 用户取消任务，可能已有数据写入服务端。
    Cancelled,
    /// 任务结束，有失败或状态待确认的记录。
    Partial,
    /// 任务因文件、配置或服务端错误提前结束。
    Failed,
}

/// 传给界面的任务快照。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
    /// 用来轮询和取消的任务 UUID。
    id: String,
    /// 任务类型。
    kind: TransferKind,
    /// 启动时的连接 ID。
    connection_id: String,
    /// 受影响的源或目标集合。
    collection: String,
    /// 当前状态。
    status: JobStatus,
    /// 已读取、已写入、失败和待确认的记录数及有限的错误明细。
    progress: TransferProgress,
    /// 任务提前结束时的错误原文。
    error: Option<String>,
}

/// 保存单个任务的状态和取消信号。
struct Job {
    /// 进度更新与界面读取共享的快照。
    view: Mutex<JobView>,
    /// 用户点击取消后设置，Rust 在发送批次前检查。
    cancelled: AtomicBool,
}

/// 一个进程共享的任务列表。锁只持有到获得任务引用，不覆盖 IO。
#[derive(Default)]
pub struct Jobs {
    /// 任务创建顺序，最后一项最新。
    entries: Mutex<Vec<Arc<Job>>>,
}

/// 在系统文件对话框里选择路径。取消选择时返回 null。
#[tauri::command]
pub async fn pick_transfer_file(
    app: tauri::AppHandle,
    save: bool,
    format: Format,
) -> Result<Option<String>, AppError> {
    match format {
        Format::Jsonl => {
            pick_file(
                app,
                save,
                "JSON Lines",
                &["jsonl", "ndjson"],
                "points.jsonl",
            )
            .await
        }
        Format::Csv => pick_file(app, save, "CSV", &["csv"], "points.csv").await,
        Format::Parquet => {
            pick_file(app, save, "Apache Parquet", &["parquet"], "points.parquet").await
        }
    }
}

/// 读取导入样本。不连接数据库，文件错误在预览区域直接显示。
#[tauri::command]
pub async fn preview_transfer_file(
    file: PathBuf,
    format: Format,
    mapping: FieldMapping,
) -> Result<String, AppError> {
    if !file.is_absolute() {
        return Err(invalid("choose an absolute file path"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let sample = formats::preview(format, &file, &mapping)?;
        serde_json::to_string_pretty(&sample).map_err(local_error)
    })
    .await
    .map_err(local_error)?
}

/// 选择本地快照源文件或下载目标。返回空值表示用户关闭了对话框。
#[tauri::command]
pub async fn pick_snapshot_file(
    app: tauri::AppHandle,
    save: bool,
    name: Option<String>,
) -> Result<Option<String>, AppError> {
    // 服务端名称仅用作文件名建议，保存目录由用户在系统对话框中选择。
    let default = name.as_deref().filter(|value| {
        value.ends_with(".snapshot")
            && !value.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
            && !value.chars().any(char::is_control)
    }).unwrap_or("collection.snapshot");
    pick_file(
        app,
        save,
        "Qdrant Snapshot",
        &["snapshot"],
        default,
    )
    .await
}

/// 按文件类型配置系统对话框，路径通过回调返回给发起命令。
async fn pick_file(
    app: tauri::AppHandle,
    save: bool,
    filter: &str,
    extensions: &[&str],
    default: &str,
) -> Result<Option<String>, AppError> {
    let (send, receive) = tokio::sync::oneshot::channel();
    let dialog = app.dialog().file().add_filter(filter, extensions);
    let callback = move |value| {
        let _ = send.send(value);
    };
    if save {
        dialog.set_file_name(default).save_file(callback);
    } else {
        dialog.pick_file(callback);
    }
    let selection: Option<tauri_plugin_dialog::FilePath> = receive.await.map_err(local_error)?;
    selection
        .map(|value| {
            value
                .into_path()
                .map(|path| path.to_string_lossy().into_owned())
                .map_err(local_error)
        })
        .transpose()
}

/// 校验任务参数并立即返回任务 ID。任务执行进度通过 `list_transfers` 获取。
#[tauri::command]
pub async fn start_transfer(
    request: TransferRequest,
    connections: State<'_, Connections>,
    jobs: State<'_, Jobs>,
) -> Result<String, AppError> {
    let source = connections.session(&request.connection_id).await?;
    let file = request.file.filter(|path| path.is_absolute());
    let target_collection = request
        .target_collection
        .filter(|name| !name.trim().is_empty());
    let filter = request
        .filter
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(invalid)?;
    let target = match request.kind {
        TransferKind::Import | TransferKind::Export if file.is_none() => {
            return Err(invalid("choose a transfer file"));
        }
        TransferKind::Import => {
            source.ensure_writable()?;
            None
        }
        TransferKind::Export => None,
        TransferKind::Copy => {
            let target_id = request
                .target_id
                .as_deref()
                .ok_or_else(|| invalid("choose a destination connection"))?;
            let name = target_collection
                .as_deref()
                .ok_or_else(|| invalid("enter a destination collection"))?;
            if target_id == request.connection_id && name == request.collection {
                return Err(invalid("source and destination collections are identical"));
            }
            let client = connections.session(target_id).await?;
            client.ensure_writable()?;
            Some(client)
        }
    };
    let id = Uuid::new_v4().to_string();
    let entry = Arc::new(Job {
        cancelled: AtomicBool::new(false),
        view: Mutex::new(JobView {
            id: id.clone(),
            kind: request.kind,
            connection_id: request.connection_id,
            collection: request.collection.clone(),
            status: JobStatus::Running,
            progress: TransferProgress::default(),
            error: None,
        }),
    });
    {
        let mut entries = jobs.entries.lock().map_err(local_error)?;
        let running = entries
            .iter()
            .filter(|entry| {
                entry.view.lock().is_ok_and(|job| {
                    matches!(job.status, JobStatus::Running | JobStatus::Cancelling)
                })
            })
            .count();
        if running >= 3 {
            return Err(invalid("at most three transfer jobs may run concurrently"));
        }
        entries.push(Arc::clone(&entry));
    }
    tauri::async_runtime::spawn(async move {
        let notify = |progress: &TransferProgress| {
            if let Ok(mut view) = entry.view.lock() {
                view.progress = progress.clone();
            }
        };
        let collection = &request.collection;
        let cancelled = &entry.cancelled;
        let outcome = match request.kind {
            TransferKind::Import => {
                import_file(
                    &source,
                    collection,
                    file.expect("validated file"),
                    request.format,
                    request.mapping,
                    Arc::clone(&entry),
                    notify,
                )
                .await
            }
            TransferKind::Export => {
                export_file(
                    &source,
                    collection,
                    file.expect("validated file"),
                    filter,
                    request.format,
                    Arc::clone(&entry),
                    notify,
                )
                .await
            }
            TransferKind::Copy => async {
                if cancelled.load(Ordering::Relaxed) { return Ok(TransferProgress::default()); }
                let client = target.as_deref().expect("validated connection");
                let name = target_collection.as_deref().expect("validated collection");
                if request.create_target {
                    create_copy_target(&source, collection, client, name).await?;
                }
                copy_points(&source, collection, client, name, filter, cancelled, notify).await
            }.await,
        };
        if let Ok(mut view) = entry.view.lock() {
            match outcome {
                Ok(progress) => {
                    view.progress = progress;
                    view.status = if cancelled.load(Ordering::Relaxed) {
                        JobStatus::Cancelled
                    } else if view.progress.failed > 0 || view.progress.uncertain > 0 {
                        JobStatus::Partial
                    } else {
                        JobStatus::Completed
                    };
                }
                Err(error) => {
                    view.status = JobStatus::Failed;
                    view.error = Some(error.detail);
                }
            }
        }
    });
    Ok(id)
}

/// JSONL 直读。CSV 与 Parquet 先按列映射成同一输入格式，映射在阻塞文件线程执行。
async fn import_file(
    session: &Session,
    collection: &str,
    path: PathBuf,
    format: Format,
    mapping: FieldMapping,
    entry: Arc<Job>,
    notify: impl Fn(&TransferProgress),
) -> Result<TransferProgress, AppError> {
    if matches!(format, Format::Jsonl) {
        return import_jsonl(session, collection, &path, &entry.cancelled, notify).await;
    }
    let temporary = tempfile::NamedTempFile::new().map_err(local_error)?;
    let staging = temporary.reopen().map_err(local_error)?;
    let job = Arc::clone(&entry);
    tauri::async_runtime::spawn_blocking(move || {
        formats::normalize(format, &path, &mapping, staging, &job.cancelled)
    })
    .await
    .map_err(local_error)??;
    import_jsonl(
        session,
        collection,
        temporary.path(),
        &entry.cancelled,
        notify,
    )
    .await
}

/// 将导出的中间 JSONL 转换为指定列格式。取消时清理临时文件，不创建目标。
async fn export_file(
    session: &Session,
    collection: &str,
    path: PathBuf,
    filter: Option<serde_json::Value>,
    format: Format,
    entry: Arc<Job>,
    notify: impl Fn(&TransferProgress),
) -> Result<TransferProgress, AppError> {
    if matches!(format, Format::Jsonl) {
        return export_jsonl(session, collection, &path, filter, &entry.cancelled, notify).await;
    }
    let temp = tempfile::tempdir().map_err(local_error)?;
    let staging = temp.path().join("points.jsonl");
    let progress = export_jsonl(
        session,
        collection,
        &staging,
        filter,
        &entry.cancelled,
        notify,
    )
    .await?;
    if !entry.cancelled.load(Ordering::Relaxed) {
        let source = std::fs::File::open(&staging).map_err(local_error)?;
        tauri::async_runtime::spawn_blocking(move || {
            formats::encode(format, source, Path::new(&path), &entry.cancelled)
        })
        .await
        .map_err(local_error)??;
    }
    Ok(progress)
}

/// 返回当前进程内的全部任务，最近创建的排在前面。
#[tauri::command]
pub fn list_transfers(jobs: State<'_, Jobs>) -> Result<Vec<JobView>, AppError> {
    let entries = jobs.entries.lock().map_err(local_error)?;
    entries
        .iter()
        .rev()
        .map(|entry| {
            entry
                .view
                .lock()
                .map(|value| value.clone())
                .map_err(local_error)
        })
        .collect()
}

/// 请求取消任务。已经完成的任务保持终态，已发出的批次等到明确响应。
#[tauri::command]
pub fn cancel_transfer(jobs: State<'_, Jobs>, id: String) -> Result<(), AppError> {
    let entries = jobs.entries.lock().map_err(local_error)?;
    for entry in entries.iter().rev() {
        let mut view = entry.view.lock().map_err(local_error)?;
        if view.id == id {
            if view.status == JobStatus::Running {
                view.status = JobStatus::Cancelling;
                entry.cancelled.store(true, Ordering::Relaxed);
            }
            return Ok(());
        }
    }
    Err(AppError::new(ErrorCode::NotFound, "transfer job not found"))
}

/// 归类需要修改的任务参数。
fn invalid(error: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::InvalidInput, error.to_string())
}
