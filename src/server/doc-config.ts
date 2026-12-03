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
