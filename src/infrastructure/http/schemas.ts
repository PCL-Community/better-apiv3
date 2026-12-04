import { z } from "@hono/zod-openapi";

export const ProblemSchema = z
    .object({
        type: z.string(),
        title: z.string(),
        status: z.number().int(),
        detail: z.string().optional(),
        instance: z.string().optional(),
        code: z.string(),
        requestId: z.string().optional(),
        errors: z
            .array(
                z.object({
                    path: z.string(),
                    message: z.string(),
                }),
            )
            .optional(),
    })
    .openapi("Problem");

export const problemContent = {
    "application/problem+json": {
        schema: ProblemSchema,
    },
};

export const errorResponses = {
    400: {
        description: "请求参数不合法",
        content: problemContent,
    },
    401: {
        description: "未登录或会话已过期",
        content: problemContent,
    },
    403: {
        description: "权限不足",
        content: problemContent,
    },
    404: {
        description: "资源不存在",
        content: problemContent,
    },
    409: {
        description: "状态冲突",
        content: problemContent,
    },
    503: {
        description: "依赖服务暂时不可用",
        content: problemContent,
    },
} as const;
