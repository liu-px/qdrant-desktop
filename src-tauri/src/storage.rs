//! 客户端数据目录、原子写入及旧版偏好迁移。目录选择记录始终位于应用配置目录。

use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

use qdrant_core::{AppError, ErrorCode, Profile};
use serde::Serialize;
use tauri::State;
use tauri_plugin_dialog::DialogExt;

use crate::{Connections, local_error};

const PROFILES: &str = "connections.json";
const PREFERENCES: &str = "preferences.json";
const LOCATION: &str = "data-directory.json";

/// 一个偏好键对应原 WebView 使用的字符串；JSON 字段保留原始精度和格式。
pub type Preferences = BTreeMap<String, String>;

/// 设置页显示的实际数据目录。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageLocation {
    /// 当前存放连接与偏好文件的目录。
    directory: PathBuf,
    /// 系统默认目录，用于判断是否提供恢复默认操作。
    default_directory: PathBuf,
    /// 切换成功、但旧文件未全部移除时，返回需要检查的原目录。
    retained_source: Option<PathBuf>,
}

/// 同一 Windows 用户的所有客户端进程通过固定位置的锁协调写入和迁移。
#[derive(Clone)]
pub struct ClientStorage {
    /// 首次安装时的数据目录，也用于保存目录指针和进程间文件锁。
    pub default_directory: PathBuf,
}

/// 读取磁盘文件；只有文件不存在时返回 None，其余 I/O 错误原样上报。
fn read_optional(path: &Path) -> Result<Option<Vec<u8>>, AppError> {
    match fs::read(path) {
        Ok(data) => Ok(Some(data)),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(local_error(err)),
    }
}

/// 在目标目录暂存并同步完整内容，最后才提交；迁移文件禁止覆盖已有目标。
fn write_atomic(path: &Path, data: &[u8], replace: bool) -> Result<(), AppError> {
    let directory = path
        .parent()
        .ok_or_else(|| local_error("Missing parent directory"))?;
    let mut file = tempfile::NamedTempFile::new_in(directory).map_err(local_error)?;
    file.write_all(data)
        .and_then(|()| file.as_file().sync_all())
        .map_err(local_error)?;
    if replace {
        file.persist(path)
    } else {
        file.persist_noclobber(path)
    }
    .map_err(local_error)?;
    Ok(())
}

/// 在已持有目录锁时读取连接；兼容首次运行以及旧版的 connections.json。
pub fn profiles(dir: &Path) -> Result<Vec<Profile>, AppError> {
    read_optional(&dir.join(PROFILES))?.map_or_else(
        || Ok(Vec::new()),
        |data| serde_json::from_slice(&data).map_err(local_error),
    )
}

/// 在已持有目录锁时，将不含密钥的连接列表写入当前目录。
pub fn save_profiles(dir: &Path, profiles: &[Profile]) -> Result<(), AppError> {
    write_atomic(
        &dir.join(PROFILES),
        &serde_json::to_vec_pretty(profiles).map_err(local_error)?,
        true,
    )
}

impl ClientStorage {
    /// 每次操作都在同一把文件锁内解析最新目录，避免其他客户端向迁移前的路径写入。
    pub fn access<T>(
        &self,
        action: impl FnOnce(&Path) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        fs::create_dir_all(&self.default_directory).map_err(local_error)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.default_directory.join("storage.lock"))
            .map_err(local_error)?;
        File::lock(&lock).map_err(local_error)?;
        let dir: PathBuf = match read_optional(&self.default_directory.join(LOCATION))? {
            Some(bytes) => serde_json::from_slice(&bytes).map_err(local_error)?,
            None => self.default_directory.clone(),
        };
        if !dir.is_absolute() || !dir.is_dir() {
            return Err(local_error(format!(
                "Data directory unavailable: {}",
                dir.display()
            )));
        }
        action(&dir)
    }

    /// 返回当前目录和默认目录；旧文件清理失败时一并返回原位置。
    fn location(&self, dir: &Path, retained_source: Option<PathBuf>) -> StorageLocation {
        StorageLocation {
            directory: dir.to_path_buf(),
            default_directory: self.default_directory.clone(),
            retained_source,
        }
    }

    /// 复制已知数据文件，提交目录指针后再移除原件。提交前失败时原目录继续生效。
    fn relocate(&self, destination: &Path) -> Result<StorageLocation, AppError> {
        self.access(|source| {
            let target_id = destination.canonicalize().map_err(local_error)?;
            if !destination.is_absolute() || !destination.is_dir() {
                return Err(local_error("Expected an existing directory"));
            }
            if target_id == source.canonicalize().map_err(local_error)? {
                return Ok(self.location(source, None));
            }
            let dest = if target_id == self.default_directory.canonicalize().map_err(local_error)? {
                &self.default_directory
            } else {
                destination
            };
            let mut files = Vec::new();
            for name in [PROFILES, PREFERENCES] {
                let path = dest.join(name);
                match fs::symlink_metadata(&path) {
                    Ok(_) => {
                        return Err(AppError::new(
                            ErrorCode::InvalidInput,
                            format!("destination_exists: {}", path.display()),
                        ));
                    }
                    Err(err) if err.kind() == ErrorKind::NotFound => {}
                    Err(err) => return Err(local_error(err)),
                }
                if let Some(bytes) = read_optional(&source.join(name))? {
                    files.push((name, bytes));
                }
            }
            let mut created = Vec::new();
            let commit = (|| {
                for (name, bytes) in &files {
                    let path = dest.join(name);
                    write_atomic(&path, bytes, false)?;
                    created.push(path);
                }
                write_atomic(
                    &self.default_directory.join(LOCATION),
                    &serde_json::to_vec(dest).map_err(local_error)?,
                    true,
                )
            })();
            if let Err(error) = commit {
                for path in created {
                    let _ = fs::remove_file(path);
                }
                return Err(error);
            }
            let mut retained = None;
            for (name, _) in files {
                if fs::remove_file(source.join(name)).is_err() {
                    retained = Some(source.to_path_buf());
                }
            }
            Ok(self.location(dest, retained))
        })
    }

    /// 首次读盘时导入旧 WebView 键。后续读取以磁盘为准，损坏的 JSON 会返回错误。
    fn load_preferences(&self, legacy: Preferences) -> Result<Preferences, AppError> {
        self.access(|dir| {
            let path = dir.join(PREFERENCES);
            if let Some(bytes) = read_optional(&path)? {
                return serde_json::from_slice(&bytes).map_err(local_error);
            }
            if dir != self.default_directory {
                return Err(local_error(format!(
                    "Missing client preferences: {}",
                    path.display()
                )));
            }
            write_atomic(
                &path,
                &serde_json::to_vec_pretty(&legacy).map_err(local_error)?,
                false,
            )?;
            Ok(legacy)
        })
    }

    /// 在锁内合并增量；None 删除一个键，未提及的其他窗口偏好保持原值。
    fn update_preferences(
        &self,
        changes: BTreeMap<String, Option<String>>,
    ) -> Result<(), AppError> {
        self.access(|dir| {
            let path = dir.join(PREFERENCES);
            let mut prefs: Preferences =
                serde_json::from_slice(&fs::read(&path).map_err(local_error)?)
                    .map_err(local_error)?;
            for (key, value) in changes {
                if let Some(value) = value {
                    prefs.insert(key, value);
                } else {
                    prefs.remove(&key);
                }
            }
            write_atomic(
                &path,
                &serde_json::to_vec_pretty(&prefs).map_err(local_error)?,
                true,
            )
        })
    }
}

/// 获取保存位置。无业务入参，返回当前目录和默认目录，I/O 失败返回本地错误。
#[tauri::command]
pub async fn client_data_location(
    state: State<'_, Connections>,
) -> Result<StorageLocation, AppError> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        storage.access(|dir| Ok(storage.location(dir, None)))
    })
    .await
    .map_err(local_error)?
}

/// 更换保存位置。reset 为真时恢复默认目录，否则通过原生窗口选目录。
/// 返回实际生效的位置；用户取消时返回 None，冲突或写入失败时保留原配置。
#[tauri::command]
pub async fn change_client_data_location(
    app: tauri::AppHandle,
    state: State<'_, Connections>,
    reset: bool,
) -> Result<Option<StorageLocation>, AppError> {
    let directory = if reset {
        state.storage.default_directory.clone()
    } else {
        let (send, receive) = tokio::sync::oneshot::channel();
        app.dialog().file().pick_folder(move |selection| {
            let _ = send.send(selection);
        });
        let Some(folder) = receive.await.map_err(local_error)? else {
            return Ok(None);
        };
        folder.into_path().map_err(local_error)?
    };
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || storage.relocate(&directory).map(Some))
        .await
        .map_err(local_error)?
}

/// 初始化客户端偏好。legacy 是旧版应用的本地键值，返回实际生效的完整偏好。
#[tauri::command]
pub async fn load_client_preferences(
    state: State<'_, Connections>,
    legacy: Preferences,
) -> Result<Preferences, AppError> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || storage.load_preferences(legacy))
        .await
        .map_err(local_error)?
}

/// 提交偏好增量。changes 中的字符串为新值，null 表示删除；成功返回空响应。
#[tauri::command]
pub async fn update_client_preferences(
    state: State<'_, Connections>,
    changes: BTreeMap<String, Option<String>>,
) -> Result<(), AppError> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || storage.update_preferences(changes))
        .await
        .map_err(local_error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;

    /// 临时目录模拟同一用户下的多个独立桌面进程。
    fn store(root: &Path) -> ClientStorage {
        ClientStorage {
            default_directory: root.join("default"),
        }
    }

    #[test]
    fn imports_once_and_relocates_only_managed_files() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let dest = root.path().join("工作区");
        fs::create_dir(&dest).unwrap();
        let legacy = Preferences::from([(
            "qdrant.templates".into(),
            r#"[{"id":18446744073709551615}]"#.into(),
        )]);
        assert_eq!(store.load_preferences(legacy.clone()).unwrap(), legacy);
        store.access(|dir| save_profiles(dir, &[])).unwrap();
        fs::write(dest.join("notes.txt"), "unchanged").unwrap();
        let moved = store.relocate(&dest).unwrap();
        assert_eq!(moved.directory, dest);
        assert!(moved.retained_source.is_none());
        assert!(!store.default_directory.join(PROFILES).exists());
        assert_eq!(fs::read(dest.join(PROFILES)).unwrap(), b"[]");
        assert_eq!(store.load_preferences(Preferences::new()).unwrap(), legacy);
        assert_eq!(store.relocate(&dest).unwrap().directory, dest);
        store.relocate(&store.default_directory).unwrap();
        assert!(!dest.join(PREFERENCES).exists());
        assert_eq!(fs::read(dest.join("notes.txt")).unwrap(), b"unchanged");
        assert_eq!(store.load_preferences(Preferences::new()).unwrap(), legacy);
    }

    #[test]
    fn conflicting_destination_leaves_original_and_target_untouched() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        store.load_preferences(Preferences::new()).unwrap();
        store.access(|dir| save_profiles(dir, &[])).unwrap();
        let dest = root.path().join("target");
        fs::create_dir(&dest).unwrap();
        fs::write(dest.join(PREFERENCES), "existing").unwrap();
        assert!(store.relocate(&dest).is_err());
        assert_eq!(fs::read(dest.join(PREFERENCES)).unwrap(), b"existing");
        assert!(!dest.join(PROFILES).exists());
        assert!(store.default_directory.join(PROFILES).exists());
        assert!(!store.default_directory.join(LOCATION).exists());
    }

    #[test]
    fn unavailable_directory_or_damaged_preferences_never_reset_data() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let dest = root.path().join("external");
        store.load_preferences(Preferences::new()).unwrap();
        fs::create_dir(&dest).unwrap();
        store.relocate(&dest).unwrap();
        fs::write(dest.join(PREFERENCES), b"broken").unwrap();
        assert!(store.load_preferences(Preferences::new()).is_err());
        assert_eq!(fs::read(dest.join(PREFERENCES)).unwrap(), b"broken");
        fs::remove_file(dest.join(PREFERENCES)).unwrap();
        assert!(store.load_preferences(Preferences::new()).is_err());
        fs::remove_dir(&dest).unwrap();
        assert!(store.load_preferences(Preferences::new()).is_err());
        assert!(!store.default_directory.join(PREFERENCES).exists());
    }

    #[test]
    fn concurrent_clients_merge_updates_across_a_move() {
        let root = tempfile::tempdir().unwrap();
        let client = store(root.path());
        let dest = root.path().join("target");
        fs::create_dir(&dest).unwrap();
        client.load_preferences(Preferences::new()).unwrap();
        let barrier = Barrier::new(7);
        std::thread::scope(|scope| {
            for index in 0..6 {
                let independent = store(root.path());
                let barrier = &barrier;
                scope.spawn(move || {
                    barrier.wait();
                    independent
                        .update_preferences(BTreeMap::from([(
                            index.to_string(),
                            Some(index.to_string()),
                        )]))
                        .unwrap();
                });
            }
            barrier.wait();
            client.relocate(&dest).unwrap();
        });
        client
            .update_preferences(BTreeMap::from([("0".into(), None)]))
            .unwrap();
        let expected = (1..6)
            .map(|i| (i.to_string(), i.to_string()))
            .collect::<Preferences>();
        assert_eq!(
            client.load_preferences(Preferences::new()).unwrap(),
            expected
        );
        assert!(!client.default_directory.join(PREFERENCES).exists());
    }
}
