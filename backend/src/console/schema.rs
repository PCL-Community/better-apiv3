use super::{
    actions::Action, content, distribution, mirrors, oauth, organization, projects, releases,
    security, settings,
};
use crate::release::{github::Connection, plans::Publish};
use schemars::{JsonSchema, SchemaGenerator, generate::SchemaSettings};
use serde_json::{Value, json};
use std::sync::LazyLock;

pub(super) async fn document() -> axum::response::Response {
    use axum::{body::Bytes, http::header, response::IntoResponse};

    static SPEC: LazyLock<Bytes> =
        LazyLock::new(|| Bytes::from(export().expect("Validated console contract")));

    (
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        SPEC.clone(),
    )
        .into_response()
}

fn fields(properties: Value) -> Value {
    let names: Vec<_> = properties.as_object().unwrap().keys().collect();
    json!({"type": "object", "required": names, "properties": properties})
}

fn registration_options() -> Value {
    let text = json!({"type": "string"});
    let credential = fields(json!({
        "type": {"const": "public-key"},
        "alg": {"type": "integer"}
    }));
    let public_key = fields(json!({
        "challenge": text,
        "rp": fields(json!({"name": text})),
        "user": fields(json!({"name": text, "id": text, "displayName": text})),
        "pubKeyCredParams": {"type": "array", "items": credential}
    }));

    fields(json!({"publicKey": public_key}))
}

fn confirmed(mut record: Value) -> Value {
    record["status"] = json!({"const": "ready"});

    let mut challenge = fields(json!({
        "status": {"const": "confirm"},
        "options": fields(json!({
            "publicKey": fields(json!({"challenge": {"type": "string"}}))
        }))
    }));

    challenge["properties"]["sudoTimeoutMinutes"] = json!({
        "type": "integer", "minimum": 1, "maximum": 720,
        "description": "仅敏感操作返回，验证成功后进入当前组织的 Sudo 模式。"
    });

    json!({"oneOf": [fields(record), challenge]})
}

fn prefix_result_refs(value: &mut Value) {
    match value {
        Value::Object(items) => {
            if let Some(Value::String(reference)) = items.get_mut("$ref")
                && let Some(name) = reference.strip_prefix("#/components/schemas/")
            {
                *reference = format!("#/components/schemas/Result{name}");
            }

            items.values_mut().for_each(prefix_result_refs);
        }
        Value::Array(items) => items.iter_mut().for_each(prefix_result_refs),
        _ => {}
    }
}

struct Catalog {
    schemas: SchemaGenerator,
    results: SchemaGenerator,
    paths: Value,
    tag: &'static str,
    prefix: &'static str,
}

impl Catalog {
    fn new() -> Self {
        let mut settings = SchemaSettings::draft2020_12();
        settings.definitions_path = "/components/schemas".into();

        Self {
            results: settings.clone().for_serialize().into_generator(),
            schemas: settings.into_generator(),
            paths: json!({}),
            tag: "登录与会话",
            prefix: "/control",
        }
    }

    fn group(&mut self, tag: &'static str, prefix: &'static str) {
        self.tag = tag;
        self.prefix = prefix;
    }

    fn output<T: JsonSchema>(&mut self) -> Value {
        let mut schema: Value = self.results.subschema_for::<T>().into();
        prefix_result_refs(&mut schema);
        schema
    }

    fn response(&mut self, name: &str) -> Value {
        use super::{distribution_lists as lists, listing::Page};
        let uuid = json!({"type": "string", "format": "uuid"});
        let integer = json!({"type": "integer", "format": "int64"});
        let text = json!({"type": "string"});

        match name {
            "plan" => self.output::<super::release_detail::ReleaseDetail>(),
            "plans" => self.output::<super::release_list::ReleaseList>(),
            "projectSummary" => self.output::<settings::read::ProjectSummary>(),
            "projectChannels" => self.output::<Vec<settings::read::ChannelSummary>>(),
            "projectTargets" => self.output::<settings::read::ProjectTargets>(),
            "localeUsage" => self.output::<settings::read::LocaleUsage>(),
            "changeSettings" => self.output::<settings::read::SettingsChanged>(),
            "account" => self.output::<super::Account>(),
            "organizationProjects" => self.output::<projects::ProjectList>(),
            "organization" => self.output::<super::overview::OrganizationSummary>(),
            "project" => self.output::<super::overview::ProjectOverview>(),
            "security" => self.output::<security::Security>(),
            "sudoStatus" | "endSudo" => self.output::<crate::passkeys::sudo::SudoStatus>(),
            "access" => self.output::<projects::Memberships>(),
            "auditLog" => self.output::<crate::access::AuditPage>(),
            "announcements" => self.output::<content::Announcements>(),
            "version" => self.output::<content::VersionDetail>(),
            "versions" => self.output::<content::VersionPage>(),
            "changeContent" => self.output::<content::ContentChange>(),
            "announcement" => self.output::<crate::content::editor::Announcement>(),
            "lobby" => self.output::<content::Lobby>(),
            "lobbyCredentials" => self.output::<content::Credentials>(),
            "inspectRepository" => self.output::<crate::release::model::Source>(),
            "releaseSettings" => self.output::<super::release_settings::ReleaseSettings>(),
            "repositories" => self.output::<crate::release::github::RepositoryList>(),
            "protectedBranches" => self.output::<crate::release::github::BranchList>(),
            "register" => confirmed(json!({"options": registration_options()})),
            "removePasskey" => confirmed(json!({"options": {"type": "null"}})),
            "consoleApi" => fields(json!({
                "openapi": text,
                "info": {"type": "object"},
                "paths": {"type": "object"},
                "components": {"type": "object"}
            })),
            "draft" => self.output::<crate::release::plans::Draft>(),
            "delegation" => self.output::<crate::publication::trust::PolicyFile>(),
            "signerScope" => self.output::<crate::signer::verify::Scope>(),
            "finishRegistration" | "createProject" => fields(json!({"id": uuid})),
            "renameOrganization" => fields(json!({"id": uuid, "name": text})),
            "revokeSession" => fields(json!({"count": integer})),
            "editDraft" => fields(json!({"id": uuid, "revision": integer})),
            "probeMirror" => fields(json!({"status": integer})),
            "releaseRef" => fields(json!({"commit": text})),
            "propose" => fields(json!({"body": text})),
            "editMirror" => fields(json!({
                "status": {"const": "ready"}, "id": uuid, "jobs": {"type": "array", "items": uuid}
            })),
            "publish" | "changePlan" => fields(json!({"status": {"const": "ready"}, "id": uuid})),
            "editDistribution" => confirmed(json!({"revision": integer})),
            "changeAccess" | "editReleaseSettings" => confirmed(json!({"id": uuid})),
            "distribution" => self.output::<distribution::Distribution>(),
            "distributionKeyHistory" => self.output::<distribution::KeyHistory>(),
            "repositoryDelivery" => self.output::<Vec<distribution::RepositoryDelivery>>(),
            "distributionKeys" => self.output::<distribution::DistributionKeys>(),
            "packages" => self.output::<lists::Counted<lists::Package>>(),
            "memberships" => self.output::<lists::Counted<lists::Membership>>(),
            "pointers" => self.output::<lists::Pointers>(),
            "publications" => self.output::<Page<lists::Snapshot>>(),
            "feeds" => self.output::<lists::Appcasts>(),
            "feedStatus" => self.output::<lists::FeedStatus>(),
            "mirrors" => self.output::<crate::mirrors::Mirrors>(),
            "jobs" => self.output::<super::jobs::JobPage>(),
            "job" | "changeJob" => self.output::<crate::jobs::JobSnapshot>(),
            _ => unreachable!("missing response schema for {name}"),
        }
    }

    fn operation(
        &mut self,
        method: &str,
        suffix: &str,
        name: &str,
        description: &str,
    ) -> &mut Value {
        let path = format!("{}{suffix}", self.prefix);
        let mut parameters = Vec::new();

        for segment in path.split('/') {
            if let Some(key) = segment.strip_prefix('{').and_then(|s| s.strip_suffix('}')) {
                let schema = match key {
                    "action" => json!({"type": "string", "enum": ["cancel", "retry"]}),
                    "digest" => json!({"type": "string", "pattern": "^[0-9a-f]{64}$"}),
                    _ => json!({"type": "string", "format": "uuid"}),
                };

                parameters.push(json!({
                    "name": key,
                    "in": "path",
                    "required": true,
                    "schema": schema
                }));
            }
        }

        let queries: &[&str] = match name {
            "loginCallback" => &["state", "code", "iss", "error"],
            "auditLog" => &[
                "targetType",
                "actor",
                "action",
                "from",
                "to",
                "limit",
                "cursor",
            ],
            "announcements" => &["cursor", "state", "search", "scope"],
            "versions" => &["cursor", "channel", "search"],
            "packages" | "memberships" => &["format", "cursor", "q"],
            "publications" => &["format", "cursor", "state", "channel"],
            "feeds" => &["cursor", "state", "channel"],
            "feedStatus" => &["channel"],
            "distributionKeyHistory" => &["usage", "cursor"],
            "localeUsage" => &["locale", "offset"],
            "organizationProjects" => &["q", "offset"],
            "access" => &["list", "q", "role", "disabled", "kind", "offset"],
            "plan" => &["progress"],
            "plans" => &["scope", "channel", "state", "q", "cursor", "limit"],
            _ => &[],
        };

        for key in queries {
            let schema = match *key {
                "usage" => {
                    json!({"type":"string","enum":["sparkle_feed","sparkle_archive","apt_repo","rpm_repo","rpm_package"]})
                }
                "list" => json!({"type":"string","enum":["members","rules"],"default":"members"}),
                "role" => json!({"type":"string","enum":["viewer","editor","maintainer","owner"]}),
                "kind" => {
                    json!({"type":"string","enum":["github_user","github_org","github_team"]})
                }
                "progress" | "disabled" => json!({"type":"boolean"}),
                "cursor" if name == "auditLog" => json!({"type": "integer", "format": "int64"}),
                "state" if name == "announcements" => {
                    json!({"type":"string","enum":["draft","published","archived"]})
                }
                "scope" if name == "announcements" => {
                    json!({"type":"string","enum":["full","titles"]})
                }
                "format" => json!({"type":"string","enum":["apt","rpm"]}),
                "state" if name == "publications" => {
                    json!({"type":"string","enum":["building","verified","awaiting_signature","rejected","superseded"]})
                }
                "state" if name == "feeds" => {
                    json!({"type":"string","enum":["draft","verified","awaiting_signature","rejected","superseded"]})
                }
                "cursor"
                    if matches!(
                        name,
                        "plans"
                            | "announcements"
                            | "packages"
                            | "memberships"
                            | "publications"
                            | "distributionKeyHistory"
                            | "feeds"
                    ) =>
                {
                    json!({"type":"string"})
                }
                "scope" if name == "plans" => json!({"type":"string","enum":["all","plans"]}),
                "state" if name == "plans" => {
                    json!({"type":"string","enum":["all","draft","processing","published","failed","cancelled"]})
                }
                "limit" if name == "plans" => {
                    json!({"type":"integer","minimum":1,"maximum":100,"default":50})
                }
                "q" if name == "plans" => json!({"type":"string","maxLength":256}),
                "offset" => json!({"type":"integer","minimum":0}),
                "limit" => json!({"type": "integer"}),
                "from" | "to" => json!({"type": "string", "format": "date-time"}),
                "actor" | "channel" | "after" | "cursor" => {
                    json!({"type": "string", "format": "uuid"})
                }
                _ => json!({"type": "string"}),
            };

            parameters.push(json!({
                "name": key,
                "in": "query",
                "required": name == "localeUsage" && *key=="locale",
                "schema": schema
            }));
        }

        let result = match name {
            "login" | "loginCallback" => {
                json!({"303": {"description": "跳转到 GitHub 或返回管理页面"}})
            }
            "logout" => json!({"204": {"description": "会话已撤销"}}),
            "jobEvents" => json!({
                "200": {
                    "description": "任务快照与进度事件",
                    "content": {
                        "text/event-stream": {"schema": {"type": "string"}}
                    }
                }
            }),
            "downloadFeed" => json!({
                "200": {
                    "description": "Sparkle Appcast",
                    "content": {
                        "application/xml": {"schema": {"type": "string"}}
                    }
                }
            }),
            _ => json!({
                "200": {
                    "description": "操作结果",
                    "content": {
                        "application/json": {"schema": self.response(name)}
                    }
                }
            }),
        };

        let operation = &mut self.paths[&path][method];
        *operation = json!({
            "operationId": name,
            "tags": [self.tag],
            "summary": description,
            "parameters": parameters,
            "responses": result
        });

        if matches!(name, "login" | "loginCallback" | "logout") {
            operation["security"] = json!([]);
        }

        if matches!(
            name,
            "register"
                | "removePasskey"
                | "changeAccess"
                | "editReleaseSettings"
                | "editDistribution"
        ) {
            operation["responses"]["428"] = json!({"$ref": "#/components/responses/428"});
        }

        for code in [
            "400", "401", "403", "404", "409", "413", "429", "500", "503",
        ] {
            operation["responses"][code] = json!({
                "$ref": format!("#/components/responses/{code}")
            });
        }

        operation
    }

    fn get(&mut self, path: &str, name: &str, description: &str) {
        self.operation("get", path, name, description);
    }

    fn post<T: JsonSchema>(&mut self, path: &str, name: &str, description: &str) {
        let schema = self.schemas.subschema_for::<T>();
        let media = if name == "login" {
            "application/x-www-form-urlencoded"
        } else {
            "application/json"
        };

        self.operation("post", path, name, description)["requestBody"] = json!({
            "required": true,
            "content": {
                (media): {"schema": schema}
            }
        });
    }

    fn finish(mut self) -> anyhow::Result<String> {
        let mut definitions = self.schemas.take_definitions(true);
        for (name, mut value) in self.results.take_definitions(true) {
            prefix_result_refs(&mut value);
            definitions.insert(format!("Result{name}"), value);
        }

        definitions.insert("Problem".into(), crate::openapi::problem()?);

        let mut result = json!({
            "openapi": "3.1.0",
            "info": {
                "title": "better-apiv3 Console API",
                "version": env!("CARGO_PKG_VERSION"),
                "description": "管理页面通过同源会话访问。写入操作需携带来源信息。\
                                部分操作需要通行密钥确认，\
                                请将验证结果放入 proof 并原样重发操作内容。"
            },
            "components": {
                "schemas": definitions,
                "securitySchemes": {
                    "session": {
                        "type": "apiKey",
                        "in": "cookie",
                        "name": "__Host-apiv3-session",
                        "description": "在本机通过 HTTP 开发时为 apiv3-session。"
                    }
                },
                "responses": {}
            },
            "security": [{"session": []}],
            "paths": self.paths
        });

        for (status, reason) in [
            ("400", "请求参数不合法"),
            ("401", "请先登录"),
            ("403", "当前操作未获授权"),
            ("404", "找不到资源"),
            ("409", "当前状态与操作不符"),
            ("413", "请求过大"),
            ("428", "需要先登记通行密钥"),
            ("429", "请求过于频繁"),
            ("500", "服务器内部错误"),
            ("503", "服务暂时不可用"),
        ] {
            result["components"]["responses"][status] = json!({
                "description": reason,
                "content": {
                    "application/problem+json": {
                        "schema": {"$ref": "#/components/schemas/Problem"}
                    }
                }
            });
        }

        Ok(serde_json::to_string_pretty(&result)? + "\n")
    }
}

pub fn export() -> anyhow::Result<String> {
    const ORG: &str = "/control/organizations/{id}";
    const PROJECT: &str = "/control/projects/{id}";

    let mut api = Catalog::new();

    api.post::<oauth::Destination>("/login", "login", "使用 GitHub 登录");
    api.get("/callback", "loginCallback", "完成 GitHub 登录");
    api.operation("post", "/logout", "logout", "退出当前会话");
    api.get("/me", "account", "查看当前账号及可访问的组织");
    api.get("/openapi.json", "consoleApi", "下载管理接口定义");

    api.group("账号安全", "/control/security");
    api.get("", "security", "查看设备、会话和通行密钥");
    api.post::<security::Registration>("/register", "register", "开始登记通行密钥");
    api.post::<security::Complete>("/finish", "finishRegistration", "完成通行密钥登记");
    api.post::<security::Remove>("/remove", "removePasskey", "移除通行密钥");
    api.post::<security::Revoke>("/revoke", "revokeSession", "撤销其他会话");

    api.group("组织", ORG);
    api.get(
        "/sudo",
        "sudoStatus",
        "查看当前会话在该组织的 Sudo 剩余时间",
    );
    api.post::<security::EndSudo>("/sudo/end", "endSudo", "结束当前会话在该组织的 Sudo 模式");
    api.get("", "organization", "查看组织概览");
    api.get("/projects", "organizationProjects", "列出组织项目");
    api.post::<organization::Rename>("/name", "renameOrganization", "修改组织名称");
    api.get("/access", "access", "查看成员和访问规则");
    api.post::<projects::Change>("/access", "changeAccess", "管理成员和访问规则");
    api.get("/audit", "auditLog", "按条件查看审计记录");
    api.post::<settings::Project>("/projects", "createProject", "创建项目");

    api.group("项目", PROJECT);
    api.get("", "project", "查看项目概览");
    api.get("/summary", "projectSummary", "查看项目基本信息");
    api.get("/channels", "projectChannels", "查看项目频道");
    api.get("/targets", "projectTargets", "查看构建目标和频道分配");
    api.get(
        "/settings/locale-usage",
        "localeUsage",
        "查看指定语言的公告和草稿引用",
    );
    api.post::<settings::Change>("/settings", "changeSettings", "修改项目、语言、目标和频道");

    api.group("公告与大厅", PROJECT);
    api.get("/announcements", "announcements", "列出公告");
    api.get("/announcements/{item}", "announcement", "查看公告和翻译");

    api.get("/lobby", "lobby", "查看大厅服务及状态");
    api.get(
        "/lobby/{service}/credentials",
        "lobbyCredentials",
        "查看心跳凭据的使用情况",
    );
    api.post::<content::Change>("/content", "changeContent", "管理公告、服务和心跳凭据");

    api.group("镜像与任务", PROJECT);
    api.get("/mirrors", "mirrors", "列出镜像");
    api.post::<Action<mirrors::Edit>>("/mirrors", "editMirror", "管理镜像和同步");
    api.post::<mirrors::Probe>("/mirrors/probe", "probeMirror", "检查镜像地址");

    api.get("/jobs", "jobs", "列出任务");
    api.get("/jobs/{job}", "job", "读取任务快照");
    api.get("/jobs/{job}/events", "jobEvents", "订阅任务状态");
    api.operation(
        "post",
        "/jobs/{job}/{action}",
        "changeJob",
        "取消或重试任务",
    );

    api.group("构建与签名", PROJECT);
    api.get("/release-settings", "releaseSettings", "查看发布设置");
    api.post::<Action<releases::SettingsEdit>>(
        "/release-settings",
        "editReleaseSettings",
        "配置发布策略和签名授权",
    );
    api.post::<releases::Export>("/delegation", "delegation", "导出离线授权策略");
    api.get("/signer-scope/{channel}", "signerScope", "下载频道签名配置");

    api.get("/release-ref", "releaseRef", "查询待发布的提交");
    api.get("/repositories", "repositories", "列出可关联的代码仓库");
    api.post::<releases::Repo>(
        "/protected-branches",
        "protectedBranches",
        "查询受保护的分支",
    );
    api.post::<Connection>("/repositories", "inspectRepository", "读取并检查仓库配置");

    api.group("版本管理", PROJECT);
    api.get("/versions", "versions", "列出已发布版本");
    api.get("/versions/{item}", "version", "查看版本信息");

    api.post::<releases::DraftEdit>("/drafts", "editDraft", "保存或删除草稿");
    api.get("/drafts/{draft}", "draft", "读取发布草稿");

    api.post::<releases::Proposal>("/proposals", "propose", "准备发布审批");
    api.get("/plans", "plans", "列出发布计划");
    api.post::<Action<Publish>>("/plans", "publish", "提交已批准的发布计划");
    api.get("/plans/{plan}", "plan", "查看发布计划和进度");
    api.post::<Action<releases::Command>>("/plans/{plan}", "changePlan", "管理发布进度");

    api.group("软件源与 Sparkle", "/control/projects/{id}/distribution");
    api.get("", "distribution", "查看分发设置");
    api.get("/keys", "distributionKeys", "查看当前分发公钥与密钥环");
    api.get(
        "/key-history",
        "distributionKeyHistory",
        "按用途查看分发密钥历史",
    );
    api.get(
        "/delivery",
        "repositoryDelivery",
        "查看各频道的软件源发布状态",
    );
    api.post::<Action<distribution::Edit>>(
        "",
        "editDistribution",
        "管理软件源、Sparkle 和分发公钥",
    );

    api.get("/packages", "packages", "列出软件包");
    api.get("/publications", "publications", "列出软件源快照");
    api.get(
        "/channels/{channel}/pointers",
        "pointers",
        "查看频道生效的快照",
    );
    api.get(
        "/channels/{channel}/packages",
        "memberships",
        "列出频道软件包",
    );

    api.get("/sparkle", "feeds", "列出 Sparkle 订阅源");
    api.get(
        "/sparkle-status",
        "feedStatus",
        "查看生效和待签名的 Sparkle 订阅源",
    );
    api.get("/sparkle/{digest}", "downloadFeed", "下载 Sparkle 订阅源");

    api.finish()
}
