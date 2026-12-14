//! 使用当前连接的数据库管理员密钥在本机签发 Qdrant JWT。
use super::{Connections, local_error, read_key};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use qdrant_core::{AppError, ErrorCode, Request, Session};
use ring::hmac;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

/// 每个集合允许授予的权限。
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum CollectionAccess { R, Rw }

/// 签名写入 access 数组的单条集合授权。
#[derive(Deserialize, Serialize)]
pub struct Grant {
    /// Qdrant 集合名称。
    collection: String,
    /// 集合的读或读写权限。
    access: CollectionAccess,
}

/// 全局只读、全局管理或显式列出的集合权限。
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope { Read, Manage, Collections(Vec<Grant>) }

/// 用于数据驱动撤销令牌的单个键值条件。
#[derive(Deserialize, Serialize)]
pub struct MatchValue {
    /// Qdrant Payload 字段路径。
    key: String,
    /// 精确匹配值，仅支持字符串、布尔值或有符号整数。
    value: Value,
}

/// 同一个 Point 必须满足全部键值条件。
#[derive(Deserialize, Serialize)]
pub struct ValueExists {
    /// 用于校验令牌的集合。
    collection: String,
    /// 必须同时匹配的字段值。
    matches: Vec<MatchValue>,
}

impl ValueExists {
    /// 拒绝空条件和 Qdrant 不支持的匹配值。
    fn validate(&self) -> Result<(), AppError> {
        if self.collection.trim().is_empty() || self.matches.is_empty() || self.matches.len() > 32
            || self.matches.iter().any(|m| m.key.trim().is_empty()
                || !(m.value.is_string() || m.value.is_boolean() || m.value.as_i64().is_some())) {
            return Err(AppError::new(ErrorCode::InvalidInput, "Validation needs a collection and 1–32 string, boolean or integer matches"));
        }
        Ok(())
    }
}

/// 校验作用域后签发带到期时间的 HS256 令牌。
fn sign(key: &str, scope: Scope, hours: u32, now: u64, validation: Option<ValueExists>) -> Result<String, AppError> {
    if key.is_empty() || !(1..=8760).contains(&hours) {
        return Err(AppError::new(ErrorCode::InvalidInput, "A database admin key and a lifetime of 1–8760 hours are required"));
    }
    let access = match scope {
        Scope::Read => json!("r"),
        Scope::Manage => json!("m"),
        Scope::Collections(grants) => {
            if grants.is_empty() || grants.iter().any(|g| g.collection.trim().is_empty()) {
                return Err(AppError::new(ErrorCode::InvalidInput, "Select at least one collection"));
            }
            json!(grants)
        }
    };
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"HS256","typ":"JWT"}"#);
    let mut claims = json!({"access": access, "exp": now + u64::from(hours) * 3600});
    if let Some(rule) = validation {
        rule.validate()?;
        claims["value_exists"] = serde_json::to_value(rule).map_err(local_error)?;
    }
    let message = format!("{header}.{}", URL_SAFE_NO_PAD.encode(claims.to_string()));
    let signature = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, key.as_bytes()), message.as_bytes());
    Ok(format!("{message}.{}", URL_SAFE_NO_PAD.encode(signature.as_ref())))
}

/// 从系统凭据读取签名密钥，用新令牌向同一实例执行只读验证后才返回给界面。
#[tauri::command]
pub async fn issue_token(state: State<'_, Connections>, id: String, scope: Scope, hours: u32, validation: Option<String>) -> Result<String, AppError> {
    let validation = validation.map(|raw| serde_json::from_str::<ValueExists>(&raw).map_err(local_error)).transpose()?;
    let (mut profile, key) = {
        let _guard = state.sessions.lock().await;
        let profile = state.load()?.into_iter().find(|p| p.id == id)
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "Connection not found"))?;
        if profile.read_only {
            return Err(AppError::new(ErrorCode::Unauthorized, "Connection is read-only"));
        }
        (profile, read_key(&id)?)
    };
    profile.grpc_url.clear();
    let admin = Session::new(&profile, &key)?;
    let telemetry = admin.execute(Request { method: "GET".into(), path: "/telemetry?details_level=0".into(), body: None }).await?;
    let data: Value = serde_json::from_str(&telemetry.body).map_err(local_error)?;
    if data.pointer("/result/app/jwt_rbac").and_then(Value::as_bool) != Some(true) {
        return Err(AppError::new(ErrorCode::InvalidInput, "Enable service.jwt_rbac on this instance"));
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(local_error)?.as_secs();
    let token = sign(&key, scope, hours, now, validation)?;
    Session::new(&profile, &token)?.collections().await?;
    Ok(token)
}



#[cfg(test)]
mod tests {
    use super::*;

    /// 原始 claim 保留条件类型，且验证信息不混入集合授权。
    #[test]
    fn conditional_claims_keep_types() {
        let rule = ValueExists { collection: "users".into(), matches: vec![
            MatchValue { key: "enabled".into(), value: json!(true) },
            MatchValue { key: "tenant".into(), value: json!(42) },
        ] };
        let jwt = sign("test-key", Scope::Read, 1, 1000, Some(rule)).unwrap();
        let payload = URL_SAFE_NO_PAD.decode(jwt.split('.').nth(1).unwrap()).unwrap();
        let value: Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(value["value_exists"]["matches"][0]["value"], true);
        assert_eq!(value["access"], "r");
        assert_eq!(value["exp"], 4600);
    }

    /// 无效条件不可签发看似带限制的令牌。
    #[test]
    fn reject_invalid_validation_rules() {
        for value in [Value::Null, json!([]), json!({}), json!(1.5)] {
            assert!(ValueExists { collection: "users".into(), matches: vec![MatchValue { key: "key".into(), value }] }.validate().is_err());
        }
        assert!(ValueExists { collection: "users".into(), matches: vec![] }.validate().is_err());
    }
}
