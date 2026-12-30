use anyhow::{Result, ensure};
use axum::{body::Bytes, http::header, response::IntoResponse};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, sync::LazyLock};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Contract {
    schemas: Value,
    operations: Vec<Operation>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Operation {
    path: String,
    method: String,
    tag: String,
    id: String,
    summary: String,
    parameters: Vec<Value>,
    request: Option<Value>,
    success: Value,
    degraded: Option<Value>,
    errors: Vec<u16>,
    #[serde(default)]
    download: bool,
}

fn header_parameter(name: &str) -> Value {
    json!({
        "name": name,
        "in": "header",
        "required": false,
        "schema": {"type": "string"}
    })
}

pub(crate) fn problem() -> Result<Value> {
    let mut contract: Contract = serde_json::from_str(include_str!("../openapi.json"))?;

    Ok(contract.schemas["Problem"].take())
}

pub fn export() -> Result<String> {
    let contract: Contract = serde_json::from_str(include_str!("../openapi.json"))?;
    let mut document = json!({
        "openapi": "3.1.0",
        "info": {
            "title": "better-apiv3 Public API",
            "version": "3.0.0",
            "description": "项目、更新、软件源、公告与大厅服务。读取公开内容无需登录，提交心跳时须使用对应服务的凭证。"
        },
        "security": [],
        "components": {
            "schemas": contract.schemas,
            "securitySchemes": {"lobby": {"type": "http", "scheme": "bearer"}},
            "responses": {}
        },
        "paths": {}
    });

    for (code, description) in [
        ("400", "请求参数不合法"),
        ("401", "缺少凭证或凭证无效"),
        ("404", "资源不存在"),
        ("413", "心跳请求体超过 8 KiB"),
        ("429", "请求过于频繁"),
        ("500", "服务器内部错误"),
        ("503", "服务暂时不可用"),
    ] {
        document["components"]["responses"][code] = json!({
            "description": description,
            "content": {
                "application/problem+json": {
                    "schema": {"$ref": "#/components/schemas/Problem"}
                }
            }
        });
    }

    let mut identifiers = HashSet::new();
    for op in contract.operations {
        ensure!(
            identifiers.insert(op.id.clone()) && document["paths"][&op.path][&op.method].is_null(),
            "Duplicate operation {}",
            op.id
        );

        let mut params = vec![];
        if op.path.starts_with("/v3/{org}/{project}") {
            for key in ["org", "project"] {
                params.push(json!({
                    "name": key,
                    "in": "path",
                    "required": true,
                    "schema": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 63
                    }
                }));
            }
        }

        params.extend(op.parameters);

        for part in op.path.split('/').filter(|s| s.starts_with('{')) {
            let key = part.trim_matches(['{', '}']);
            ensure!(
                params
                    .iter()
                    .any(|p| p["name"] == key && p["in"] == "path" && p["required"] == true),
                "Missing parameter {key} in {}",
                op.path
            );
        }

        let mut responses = json!({"200": op.success});
        for code in op.errors.into_iter().chain([429, 500, 503]) {
            let key = code.to_string();
            ensure!(
                document["components"]["responses"][&key].is_object(),
                "Undocumented status {code}"
            );

            responses[&key] = json!({"$ref": format!("#/components/responses/{code}")});
        }

        if let Some(degraded) = op.degraded {
            responses["503"] = degraded;
        }

        if op.method == "get" && op.tag != "System" {
            params.push(header_parameter("If-None-Match"));
            responses["304"] = json!({"description": "内容未变，可使用本地副本"});
        }

        if op.download {
            params.extend([header_parameter("Range"), header_parameter("If-Range")]);
            responses["206"] = json!({"description": "部分文件", "content": op.success["content"]});
            responses["416"] = json!({"description": "请求的文件范围无效"});
        }

        if op.id == "getSignedChannelHead" {
            responses["200"]["headers"] = json!({
                "X-ApiV3-Delegation": {
                    "description": "频道授权文件的 SHA-256 摘要",
                    "schema": {"type": "string"}
                }
            });
        }

        let mut data = json!({
            "operationId": op.id,
            "summary": op.summary,
            "tags": [op.tag],
            "parameters": params,
            "responses": responses
        });

        if let Some(body) = op.request {
            data["requestBody"] = body;
            data["security"] = json!([{"lobby": []}]);
        }

        document["paths"][&op.path][op.method] = data;
    }

    Ok(serde_json::to_string_pretty(&document)? + "\n")
}

pub async fn public() -> impl IntoResponse {
    static SPEC: LazyLock<Bytes> =
        LazyLock::new(|| Bytes::from(export().expect("Validated public contract")));

    (
        [
            (header::CONTENT_TYPE, "application/json; charset=utf-8"),
            (header::CACHE_CONTROL, "public, max-age=300"),
        ],
        SPEC.clone(),
    )
}
