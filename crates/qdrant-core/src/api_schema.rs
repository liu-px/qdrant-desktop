//! 来自 Qdrant 1.20.2 发布标签的 REST 请求正文校验。

use std::sync::OnceLock;

use serde_json::{Value, json};

use crate::{AppError, ErrorCode};

/// 应用构建时随包提供的接口和请求模式。
const SPEC: &str = include_str!("../../../src/qdrant-api-1.20.2.json");

/// 解析后的 OpenAPI 请求模式文档。
static DOCUMENT: OnceLock<Value> = OnceLock::new();

/// 校验预设请求正文。接口无正文时只接受空值，其中 multipart 请求由文件操作处理。
pub fn validate(operation: &str, body: Option<&str>) -> Result<(), AppError> {
    let document = DOCUMENT.get_or_init(|| serde_json::from_str(SPEC).expect("valid Qdrant API catalog"));
    let operation = document["operations"].as_array().and_then(|entries| {
        entries.iter().find(|entry| entry["id"].as_str() == Some(operation))
    }).ok_or_else(|| invalid("unknown OpenAPI operation"))?;
    if operation["multipart"] == true {
        return Err(invalid("use the snapshot file form for multipart requests"));
    }
    let Some(body) = body else {
        return if operation["required"] == true { Err(invalid("request body is required")) } else { Ok(()) };
    };
    if operation["schema"].is_null() {
        return Err(invalid("this API does not accept a JSON request body"));
    }
    let value: Value = serde_json::from_str(body).map_err(invalid)?;
    let schema = json!({
        "$id": "qdrant://api/request-schemas",
        "$defs": document["schemas"],
        "allOf": [operation["schema"]],
    });
    let validator = jsonschema::draft202012::options().build(&schema)
        .map_err(|err| AppError::new(ErrorCode::Local, format!("invalid built-in request schema: {err}")))?;
    validator.validate(&value).map_err(invalid)
}

/// 将请求输入错误归入界面本地化的输入错误类型。
fn invalid(error: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::InvalidInput, error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 校验目录可区分合法 Point ID、类型错误和缺少必填字段。
    #[test]
    fn request_schema_validates_64_bit_point_id() {
        assert!(validate("upsert_points", Some(r#"{"points":[{"id":18446744073709551615,"vector":[0,1,0]}]}"#)).is_ok());
        assert!(validate("upsert_points", Some(r#"{"points":[{"id":[],"vector":[0,1,0]}]}"#)).is_err());
        assert!(validate("upsert_points", Some(r#"{"points":[{"id":1}]}"#)).is_err());
    }

    /// JSON 操作不能把缺少正文误认为可选；无正文接口和文件上传仍使用各自的入口。
    #[test]
    fn json_operations_require_a_body() {
        let document: Value = serde_json::from_str(SPEC).unwrap();
        for operation in document["operations"].as_array().unwrap() {
            let id = operation["id"].as_str().unwrap();
            if !operation["schema"].is_null() {
                let error = validate(id, None).unwrap_err();
                assert!(error.detail.contains("request body is required"), "{id}: {error:?}");
                assert!(validate(id, Some("   ")).is_err(), "{id}");
            } else if operation["multipart"] != true {
                assert!(validate(id, None).is_ok(), "{id}");
                assert!(validate(id, Some("{}")).is_err(), "{id}");
            }
        }
    }

    /// 批量操作必须包含 operations，示例结构和目标 ID 类型均需校验。
    #[test]
    fn batch_update_checks_envelope_and_operations() {
        assert!(validate("batch_update", Some(r#"{"operations":[]}"#)).is_ok());
        assert!(validate("batch_update", Some(r#"{"operations":[{"set_payload":{"payload":{"example_field":"example value"},"points":[1]}}]}"#)).is_ok());
        for body in ["{}", "null", "[]", r#"{"operations":null}"#, r#"{"operations":[{"set_payload":{"payload":{},"points":[{}]}}]}"#] {
            assert!(validate("batch_update", Some(body)).is_err(), "{body}");
        }
    }
}
