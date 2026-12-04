import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";

import {
    AccessRuleListSchema,
    AccessRuleParamsSchema,
    AccessRuleSchema,
    CreateAccessRuleSchema,
    CreateMemberSchema,
    MemberListSchema,
    MemberParamsSchema,
    MemberSchema,
    OrganizationListSchema,
    OrganizationParamsSchema,
    OrganizationWithRoleSchema,
    UpdateMemberSchema,
    UpdateOrganizationSchema,
} from "./schemas";
import {
    addMember,
    createAccessRule,
    deleteAccessRule,
    getOrganization,
    listAccessRules,
    listMembers,
    listOrganizations,
    updateMember,
    updateOrganization,
} from "./service";

const tags = ["Organizations"];

const listRoute = createRoute({
    method: "get",
    path: "/",
    tags,
    operationId: "listOrganizations",
    summary: "列出当前用户可访问的组织",
    responses: {
        200: {
            description: "组织列表",
            content: {
                "application/json": {
                    schema: OrganizationListSchema,
                },
            },
        },
        ...errorResponses,
    },
});

const getRoute = createRoute({
    method: "get",
    path: "/{orgId}",
    tags,
    operationId: "getOrganization",
    summary: "获取组织详情",
    request: {
        params: OrganizationParamsSchema,
    },
    responses: {
        200: {
            description: "组织详情",
            content: {
                "application/json": {
                    schema: OrganizationWithRoleSchema,
                },
            },
        },
        ...errorResponses,
    },
});

const updateRoute = createRoute({
    method: "patch",
    path: "/{orgId}",
    tags,
    operationId: "updateOrganization",
    summary: "修改组织展示名称",
    request: {
        params: OrganizationParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: UpdateOrganizationSchema,
                },
            },
        },
    },
    responses: {
        200: {
            description: "更新后的组织",
            content: {
                "application/json": {
                    schema: OrganizationWithRoleSchema,
                },
            },
        },
        ...errorResponses,
    },
});

const listMembersRoute = createRoute({
    method: "get",
    path: "/{orgId}/members",
    tags,
    operationId: "listOrganizationMembers",
    summary: "列出组织成员和有效角色",
    request: {
        params: OrganizationParamsSchema,
    },
    responses: {
        200: {
            description: "成员列表",
            content: {
                "application/json": {
                    schema: MemberListSchema,
                },
            },
        },
        ...errorResponses,
    },
});

const addMemberRoute = createRoute({
    method: "post",
    path: "/{orgId}/members",
    tags,
    operationId: "addOrganizationMember",
    summary: "按 GitHub 数字 ID 添加显式成员",
    request: {
        params: OrganizationParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: CreateMemberSchema,
                },
            },
        },
    },
    responses: {
        201: {
            description: "已添加的成员",
            content: {
                "application/json": {
                    schema: MemberSchema,
                },
            },
        },
        ...errorResponses,
    },
});

const updateMemberRoute = createRoute({
    method: "patch",
    path: "/{orgId}/members/{userId}",
    tags,
    operationId: "updateOrganizationMember",
    summary: "修改成员角色或禁用成员",
    request: {
        params: MemberParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: UpdateMemberSchema,
                },
            },
        },
    },
    responses: {
        200: {
            description: "更新后的成员",
            content: {
                "application/json": {
                    schema: MemberSchema,
                },
            },
        },
        ...errorResponses,
    },
});

const listAccessRulesRoute = createRoute({
    method: "get",
    path: "/{orgId}/access-rules",
    tags: ["Access"],
    operationId: "listOrganizationAccessRules",
    summary: "列出组织的 GitHub 登录规则",
    request: {
        params: OrganizationParamsSchema,
    },
    responses: {
        200: {
            description: "登录规则列表",
            content: {
                "application/json": {
                    schema: AccessRuleListSchema,
                },
            },
        },
        ...errorResponses,
    },
});

const createAccessRuleRoute = createRoute({
    method: "post",
    path: "/{orgId}/access-rules",
    tags: ["Access"],
    operationId: "createOrganizationAccessRule",
    summary: "创建 GitHub 用户、组织或 Team 登录规则",
    request: {
        params: OrganizationParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: CreateAccessRuleSchema,
                },
            },
        },
    },
    responses: {
        201: {
            description: "已创建的登录规则",
            content: {
                "application/json": {
                    schema: AccessRuleSchema,
                },
            },
        },
        ...errorResponses,
    },
});

const deleteAccessRuleRoute = createRoute({
    method: "delete",
    path: "/{orgId}/access-rules/{ruleId}",
    tags: ["Access"],
    operationId: "deleteOrganizationAccessRule",
    summary: "删除登录规则",
    request: {
        params: AccessRuleParamsSchema,
    },
    responses: {
        204: {
            description: "已删除",
        },
        ...errorResponses,
    },
});

export function createOrganizationRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(listRoute, async (c) => {
        const session = c.get("session");
        const items = await listOrganizations(session.user.id);
        return c.json({ items, nextCursor: null }, 200);
    });

    app.openapi(getRoute, async (c) => {
        const session = c.get("session");
        const { orgId } = c.req.valid("param");
        const organization = await getOrganization(session.user.id, orgId);
        return c.json(organization, 200);
    });

    app.openapi(updateRoute, async (c) => {
        const session = c.get("session");
        const { orgId } = c.req.valid("param");
        const input = c.req.valid("json");
        const organization = await updateOrganization(
            session.user.id,
            orgId,
            input,
            c.get("requestId") ?? null,
        );
        return c.json(organization, 200);
    });

    app.openapi(listMembersRoute, async (c) => {
        const session = c.get("session");
        const { orgId } = c.req.valid("param");
        const items = await listMembers(session.user.id, orgId);
        return c.json({ items, nextCursor: null }, 200);
    });

    app.openapi(addMemberRoute, async (c) => {
        const session = c.get("session");
        const { orgId } = c.req.valid("param");
        const input = c.req.valid("json");
        const member = await addMember(session.user.id, orgId, input, c.get("requestId") ?? null);
        return c.json(member, 201);
    });

    app.openapi(updateMemberRoute, async (c) => {
        const session = c.get("session");
        const { orgId, userId } = c.req.valid("param");
        const input = c.req.valid("json");
        const member = await updateMember(
            session.user.id,
            orgId,
            userId,
            input,
            c.get("requestId") ?? null,
        );
        return c.json(member, 200);
    });

    app.openapi(listAccessRulesRoute, async (c) => {
        const session = c.get("session");
        const { orgId } = c.req.valid("param");
        const items = await listAccessRules(session.user.id, orgId);
        return c.json({ items, nextCursor: null }, 200);
    });

    app.openapi(createAccessRuleRoute, async (c) => {
        const session = c.get("session");
        const { orgId } = c.req.valid("param");
        const input = c.req.valid("json");
        const rule = await createAccessRule(
            session.user.id,
            orgId,
            input,
            c.get("requestId") ?? null,
        );
        return c.json(rule, 201);
    });

    app.openapi(deleteAccessRuleRoute, async (c) => {
        const session = c.get("session");
        const { orgId, ruleId } = c.req.valid("param");
        await deleteAccessRule(session.user.id, orgId, ruleId, c.get("requestId") ?? null);
        return c.body(null, 204);
    });

    return app;
}
