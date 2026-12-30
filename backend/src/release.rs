pub mod files;
#[cfg(test)]
pub(crate) mod fixture;
pub mod github;
pub mod model;
pub mod plans;
pub mod runner;
pub mod settings;

use crate::http::ApiError;
use sha2::{Digest, Sha256};

pub type Result<T> = std::result::Result<T, ApiError>;

pub fn sha(bytes: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(bytes.as_ref()))
}

pub fn invalid(field: &'static str) -> ApiError {
    ApiError::invalid(field)
}

pub fn conflict(code: &'static str, message: &'static str) -> ApiError {
    ApiError::new(409, code, message)
}

pub fn missing() -> ApiError {
    ApiError::new(404, "AUTOMATION_NOT_FOUND", "发布配置或计划不存在")
}

pub fn unavailable() -> ApiError {
    ApiError::new(503, "AUTOMATION_DISABLED", "请先配置 GitHub App 和对象存储")
}

pub fn decode<T: serde::de::DeserializeOwned>(value: serde_json::Value) -> Result<T> {
    serde_json::from_value(value).map_err(|_| conflict("BUILD_PROFILE_INVALID", "发布配置无效"))
}

pub fn approval(bytes: &[u8]) -> Result<model::Approval> {
    serde_json::from_slice(bytes).map_err(|_| conflict("APPROVAL_INVALID", "发布批准内容无效"))
}
