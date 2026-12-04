export const publicDocConfig = {
    openapi: "3.1.0",
    info: {
        title: "better-apiv3 Public API",
        version: "3.0.0",
        description: "项目清单、公告与大厅状态的公共只读接口。",
    },
    security: [],
    tags: [
        {
            name: "System",
            description: "服务状态与基础信息。",
        },
        {
            name: "Projects",
            description: "公开项目元数据。",
        },
        {
            name: "Announcements",
            description: "公告与语言回退。",
        },
        {
            name: "Lobby",
            description: "大厅状态与服务心跳。",
        },
        {
            name: "Manifests",
            description: "更新清单与不可变清单对象。",
        },
    ],
};

export const adminDocConfig = {
    openapi: "3.1.0",
    info: {
        title: "better-apiv3 Admin API",
        version: "3.0.0",
        description: "管理后台使用的组织、成员和项目接口。",
    },
    security: [{ cookieAuth: [] }],
    tags: [
        {
            name: "Organizations",
            description: "组织与成员管理。",
        },
        {
            name: "Access",
            description: "GitHub 登录规则与角色映射。",
        },
        {
            name: "Projects",
            description: "项目、目标与频道管理。",
        },
        {
            name: "Targets",
            description: "项目目标管理。",
        },
        {
            name: "Channels",
            description: "项目频道管理。",
        },
        {
            name: "Announcements",
            description: "公告与翻译管理。",
        },
        {
            name: "Lobby",
            description: "大厅服务与凭证管理。",
        },
        {
            name: "Mirrors",
            description: "存储镜像配置。",
        },
    ],
    components: {
        securitySchemes: {
            cookieAuth: {
                type: "apiKey" as const,
                in: "cookie" as const,
                name: "better-auth.session_token",
                description: "Better Auth 会话 Cookie，生产环境带 __Secure- 前缀。",
            },
        },
    },
};
