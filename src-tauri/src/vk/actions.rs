//! Parsing helpers for VK collection mutations (`audio.add` / `audio.delete`).
//!
//! Only ids/statuses are extracted; raw VK payloads, URLs and messages never
//! leave this module.

use serde_json::Value;

use crate::vk::error::VkError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParsedAddResponse {
    pub new_audio_id: i64,
    pub new_owner_id: Option<i64>,
    pub errors_count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedDeleteResponse {
    pub removed_audio_ids: Vec<String>,
    pub accepted: bool,
}

fn first_error_code(errors: Option<&Vec<Value>>) -> Option<i32> {
    let error = errors?.first()?;
    error
        .get("error_code")
        .and_then(Value::as_i64)
        .map(|code| code as i32)
}

/// Current VK returns:
/// `{items_count: 1, errors_count: 0, items: [{new_audio_id, audio_raw_id, new_owner_id}], errors: []}`.
/// Older/alternative responses return the created audio id as an integer.
pub fn parse_add_response(response: &Value) -> Result<ParsedAddResponse, VkError> {
    if let Some(id) = response.as_i64() {
        if id > 0 {
            return Ok(ParsedAddResponse {
                new_audio_id: id,
                new_owner_id: None,
                errors_count: 0,
            });
        }
        return Err(VkError::ActionFailed);
    }
    let Some(object) = response.as_object() else {
        return Err(VkError::UnexpectedResponse);
    };
    let errors_count = object
        .get("errors_count")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let errors = object.get("errors").and_then(Value::as_array);
    if let Some(items) = object.get("items").and_then(Value::as_array) {
        for item in items {
            let Some(audio_id) = item.get("new_audio_id").and_then(Value::as_i64) else {
                continue;
            };
            if audio_id <= 0 {
                continue;
            }
            let owner_id = item.get("new_owner_id").and_then(Value::as_i64);
            return Ok(ParsedAddResponse {
                new_audio_id: audio_id,
                new_owner_id: owner_id,
                errors_count,
            });
        }
    }
    if errors_count > 0 || errors.map(|list| !list.is_empty()).unwrap_or(false) {
        return Err(match first_error_code(errors) {
            Some(code) if code > 0 => VkError::from_vk_api_code(code),
            _ => VkError::ActionFailed,
        });
    }
    Err(VkError::UnexpectedResponse)
}

/// Current VK returns `{audio_ids: ["owner_audio", ...]}`; older API returns
/// boolean true/1. An empty `audio_ids` list means the item was already absent.
pub fn parse_delete_response(response: &Value) -> Result<ParsedDeleteResponse, VkError> {
    if let Some(accepted) = response.as_bool() {
        return Ok(ParsedDeleteResponse {
            removed_audio_ids: Vec::new(),
            accepted,
        });
    }
    if let Some(number) = response.as_i64() {
        return Ok(ParsedDeleteResponse {
            removed_audio_ids: Vec::new(),
            accepted: number != 0,
        });
    }
    let Some(object) = response.as_object() else {
        return Err(VkError::UnexpectedResponse);
    };
    if let Some(items) = object.get("audio_ids").and_then(Value::as_array) {
        let removed_audio_ids = items
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        return Ok(ParsedDeleteResponse {
            removed_audio_ids,
            accepted: true,
        });
    }
    if let Some(errors) = object.get("errors").and_then(Value::as_array) {
        if !errors.is_empty() {
            return Err(match first_error_code(Some(errors)) {
                Some(code) if code > 0 => VkError::from_vk_api_code(code),
                _ => VkError::ActionFailed,
            });
        }
    }
    if let Some(accepted) = object.get("success").and_then(Value::as_bool) {
        return Ok(ParsedDeleteResponse {
            removed_audio_ids: Vec::new(),
            accepted,
        });
    }
    Err(VkError::UnexpectedResponse)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_current_add_response() {
        let response = json!({
            "items_count": 1,
            "errors_count": 0,
            "items": [{
                "new_audio_id": 456246171,
                "audio_raw_id": "474499160_456632213",
                "new_owner_id": 446806099
            }],
            "errors": []
        });
        let parsed = parse_add_response(&response).unwrap();
        assert_eq!(parsed.new_audio_id, 456246171);
        assert_eq!(parsed.new_owner_id, Some(446806099));
        assert_eq!(parsed.errors_count, 0);
    }

    #[test]
    fn parses_numeric_and_error_add_responses() {
        let parsed = parse_add_response(&json!(123)).unwrap();
        assert_eq!(parsed.new_audio_id, 123);
        assert_eq!(parsed.new_owner_id, None);
        assert_eq!(parse_add_response(&json!(0)), Err(VkError::ActionFailed));
        let partial = json!({
            "items_count": 0,
            "errors_count": 1,
            "items": [],
            "errors": [{"error_code": 201, "error_msg": "secret message"}]
        });
        assert_eq!(parse_add_response(&partial), Err(VkError::AccessDenied));
        let generic_error = json!({
            "items_count": 0,
            "errors_count": 1,
            "items": [],
            "errors": [{}]
        });
        assert_eq!(
            parse_add_response(&generic_error),
            Err(VkError::ActionFailed)
        );
    }

    #[test]
    fn parses_delete_responses() {
        let current = json!({"audio_ids": ["446806099_456246171"]});
        let parsed = parse_delete_response(&current).unwrap();
        assert!(parsed.accepted);
        assert_eq!(parsed.removed_audio_ids, vec!["446806099_456246171"]);
        let empty = parse_delete_response(&json!({"audio_ids": []})).unwrap();
        assert!(empty.accepted);
        assert!(empty.removed_audio_ids.is_empty());
        assert!(parse_delete_response(&json!(true)).unwrap().accepted);
        assert!(!parse_delete_response(&json!(false)).unwrap().accepted);
        assert!(parse_delete_response(&json!({"errors": [{"error_code": 6}]})).is_err());
        assert_eq!(
            parse_delete_response(&json!({"weird": true})),
            Err(VkError::UnexpectedResponse)
        );
    }
}
