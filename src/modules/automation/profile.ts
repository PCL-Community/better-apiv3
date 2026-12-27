import { getDb } from "@/infrastructure/db";
import {
    automationChannels,
    buildProfiles,
    channels,
    projects,
    projectTargets,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { recordAudit } from "@/modules/audit/service";
import { CreateTargetSchema } from "@/modules/projects/schemas";
import { eq } from "drizzle-orm";
import { parse } from "yaml";
import { z } from "zod";
import { api, getHead, getSourceVersion, GitHubError } from "./github";
import { type AutomationSettings, jsonPointer, repositoryPath, workflow } from "./protocol";
import { authorizeRepository, type connectionSchema, repositoryError } from "./repository";

const build = z
    .strictObject({
        workflow,
        followUps: z.array(workflow).max(16).optional(),
        reusableWorkflows: z.array(workflow).max(16).default([]),
        versionFile: repositoryPath,
        basePointer: jsonPointer,
        codePointer: jsonPointer,
    })
    .refine((value) => {
        const names = [
            value.workflow,
            ...value.reusableWorkflows,
            ...(
                value.followUps ?? []
            ),
        ];
        return new Set(names).size === names.length && value.basePointer !== value.codePointer;
    });
const platform = z
    .strictObject({
        architectures: z
            .array(z.enum(["x64", "arm64", "universal"]))
            .min(1)
            .max(3),
        packages: z
            .array(z.string().regex(/^[a-z0-9-]{1,32}$/))
            .min(1)
            .max(32),
        direct: z.string(),
    })
    .refine(
        (p) => p.packages.includes(p.direct) && new Set(p.architectures).size
               === p.architectures.length,
    );
const spec = z.strictObject({
    version: z.literal(1),
    build,
    sparkle: z.boolean().default(false),
    channels: z
        .record(z.string().regex(/^[a-z0-9-]{1,63}$/), z.enum(["stable", "beta", "nightly"]))
        .default({}),
    platforms: z.partialRecord(z.enum(["windows", "linux", "macos"]), platform),
});
type FollowUpInputs = Record<string, { required: boolean; options?: string[]; type: string }>;
export type BuildProfile = z.infer<typeof build> & {
    followUpInputs?: Record<string, FollowUpInputs>;
    repository: string;
    repositoryId: number;
    ref: string;
    github: boolean;
    sparkle: boolean;
    commit: string;
    baseline: { base: string; code: number };
    targetIds: string[];
    repositories: ("apt" | "rpm")[];
    channels: z.infer<typeof spec>["channels"];
};

const invalid = (message: string) => ApiError.conflict("BUILD_PROFILE_INVALID", message);

export function parseBuildSpec(bytes: Buffer) {
    if (bytes.length > 65536) {
        throw invalid("构建描述文件过大");
    }
    try {
        const descriptor = spec.parse(parse(
            bytes.toString("utf8"),
            { maxAliasCount: 0, schema: "core" },
        ));
        const targets = Object.entries(descriptor.platforms).flatMap(([platform, p]) =>
            p!.architectures.map((arch) =>
                CreateTargetSchema.parse({
                    platform,
                    arch,
                    packageFormat: p!.direct,
                    delivery: "direct",
                }),
            ),
        );
        if (!targets.length) {
            throw new Error();
        }
        const linux = descriptor.platforms.linux?.packages ?? [];
        const repositories: BuildProfile["repositories"] = [];
        if (linux.includes("deb")) {
            repositories.push("apt");
        }
        if (linux.includes("rpm")) {
            repositories.push("rpm");
        }
        if (repositories.length
            && descriptor.platforms.linux?.architectures.includes("universal")) {
            throw ApiError.conflict(
                "REPOSITORY_ARCH_UNSUPPORTED",
                "Linux universal 不支持 DEB 或 RPM 软件源",
            );
        }
        return {
            ...descriptor.build,
            sparkle: descriptor.sparkle,
            channels: descriptor.channels,
            repositories,
            targets,
        };
    } catch (error) {
        if (error instanceof ApiError) {throw error;}
        throw invalid("请检查 .apiv3/release.yml 中的工作流、平台和安装包格式");
    }
}

export function checkProfile(profile: BuildProfile, channel: string, settings: AutomationSettings) {
    if (settings.github?.followUps.some((f) => !profile.followUps?.includes(f.workflow))) {
        throw ApiError.conflict("BUILD_FOLLOW_UP_INVALID", "请在构建描述中声明发布后的工作流");
    }
    for (const follow of settings.github?.followUps ?? []) {
        const spec = profile.followUpInputs?.[follow.workflow];
        if (!spec || Object.keys(follow.inputs).some(name => !Object.hasOwn(spec, name)) ||
            Object.entries(spec).some(([name, field]) => {
                const value = follow.inputs[name];
                if (value === undefined) {return field.required;}
                return (
                           field.required && !value.trim()
                       ) || (
                           field.options && !field.options.includes(value)
                       ) ||
                       (
                           field.type === "boolean" && !["true", "false"].includes(value)
                       ) ||
                       (
                           field.type === "number" && (
                                          !value.trim() || !Number.isFinite(Number(value))
                                      )
                       );
            })) {
            throw ApiError.conflict(
                "BUILD_FOLLOW_UP_INPUTS",
                "请检查发布后工作流的必填参数和可选值",
            );
        }
    }
    const rule = profile.channels[channel];
    if (
        profile.repositoryId !== settings.repositoryId ||
        profile.repository !== settings.repository ||
        profile.ref !== settings.ref ||
        profile.workflow !== settings.workflow ||
        profile.reusableWorkflows.some((w) => !settings.reusableWorkflows.includes(w)) ||
        settings.reusableWorkflows.some((w) => !profile.reusableWorkflows.includes(w)) ||
        settings.targetIds.some((id) => !profile.targetIds.includes(id)) ||
        (
            settings.sparkle && !profile.sparkle
        ) ||
        (
            settings.github && !profile.github
        ) ||
        settings.repositories?.some((r) => !profile.repositories.includes(r)) ||
        (
            Object.keys(profile.channels).length && !rule
        ) ||
        (
            rule && (
                     rule === "nightly"
                 ) !== !!settings.schedule
        ) ||
        (
            settings.schedule &&
            (
                settings.schedule.versionFile !== profile.versionFile ||
                settings.schedule.basePointer !== profile.basePointer ||
                settings.schedule.codePointer !== profile.codePointer
            )
        ) ||
        (
            rule === "nightly" && settings.schedule?.suffix !== "nightly"
        ) ||
        (
            rule && rule !== "nightly" && settings.versionRule !== (
                     rule === "stable"
                         ? "semver"
                         : "beta"
                 )
        )
    ) {
        throw invalid("频道设置与仓库声明不匹配，请先检查构建来源、目标和版本规则");
    }
}

export async function getBuildProfile(projectId: string) {
    const [saved] = await getDb()
        .select()
        .from(buildProfiles)
        .where(eq(buildProfiles.projectId, projectId));
    return saved?.profile ?? null;
}

async function required<T>(result: Promise<T>, code: string, message: string) {
    try {
        return await result;
    } catch (error) {
        if (error instanceof GitHubError && error.status === 404) {
            throw ApiError.conflict(code, message);
        }
        throw error;
    }
}

const dispatchInputs = [
    "plan_id",
    "plan_sha256",
    "expected_sha",
    "channel",
    "version",
    "version_code",
    "build_spec",
];
const dispatchSpec = z.object({
    on: z.object({
        workflow_dispatch: z.object({
            inputs: z.record(
                z.string(),
                z.object({
                    type: z.string().default("string"),
                    options: z.array(z.string()).optional(),
                    required: z.boolean().optional(),
                    default: z.unknown().optional(),
                }),
            ),
        }),
    }),
});

function verifyWorkflowFile(file: unknown, kind: "build" | "followUp" | "reusable") {
    try {
        const { content } = z
            .object({
                encoding: z.literal("base64"),
                type: z.literal("file"),
                content: z.string().max(1_500_000),
            })
            .parse(file);
        const doc = parse(Buffer.from(content, "base64").toString("utf8"), {
            maxAliasCount: 0,
            schema: "core",
        });
        if (kind === "reusable") {
            const { on } = z
                .object({
                    on: z.union([
                        z.literal("workflow_call"),
                        z.array(z.string()),
                        z.record(z.string(), z.unknown()),
                    ]),
                })
                .parse(doc);
            if (
                typeof on === "string" ||
                (
                    Array.isArray(on)
                        ? on.includes("workflow_call")
                        : Object.hasOwn(on, "workflow_call")
                )
            ) {
                return;
            }
        } else {
            const { inputs } = dispatchSpec.parse(doc).on.workflow_dispatch;
            const expected = kind === "build"
                ? dispatchInputs
                : ["tag", "apiv3_request"];
            const missing = expected.some(
                (name) => !["string", "choice"].includes(inputs[name]?.type ?? ""),
            );
            const extraRequired =
                kind === "build" &&
                Object.entries(inputs).some(
                    ([name, data]) =>
                !expected.includes(name) && data.required && data.default === undefined,
                );
            if (!missing && !extraRequired) {
                if (kind === "followUp") {
                    return Object.fromEntries(Object.entries(inputs)
                        .filter(([name]) => !expected.includes(name))
                        .map(([name, field]) => [
                            name, {
                                required: !!field.required && field.default === undefined,
                                options: field.options, type: field.type,
                            },
                        ]));
                }
                return;
            }
        }
    } catch {
        throw ApiError.conflict("BUILD_WORKFLOW_INVALID", "请检查 GitHub Actions 工作流格式和输入");
    }
    throw ApiError.conflict(
        "BUILD_WORKFLOW_INVALID",
        "请检查 GitHub Actions 工作流的触发方式和输入",
    );
}

async function readProfile(input: z.infer<typeof connectionSchema>, actorUserId: string) {
    const { repository, ref, github } = input;
    const option = await authorizeRepository(actorUserId, repository, github);
    const source = { repository: option.repository, repositoryId: option.repositoryId, ref };
    const commit = await required(
        getHead(source),
        "GITHUB_BRANCH_MISSING",
        "请检查所选分支是否存在",
    );
    const file = z
        .object({
            encoding: z.literal("base64"),
            content: z.string().max(96000),
            type: z.literal("file"),
        })
        .safeParse(
            await required(
                api(source, "/contents/.apiv3/release.yml?ref=" + commit),
                "BUILD_DESCRIPTOR_MISSING",
                "该分支缺少 .apiv3/release.yml",
            ),
        );
    if (!file.success) {
        throw invalid("构建描述文件无效");
    }
    const { targets, ...details } = parseBuildSpec(Buffer.from(file.data.content, "base64"));
    const verifyWorkflow = async (name: string) => {
        const status = await required(
            api(source, "/actions/workflows/" + name),
            "BUILD_WORKFLOW_MISSING",
            "请将工作流注册到默认分支",
        );
        if (!z.object({ state: z.literal("active") }).safeParse(status).success) {
            throw ApiError.conflict("BUILD_WORKFLOW_DISABLED", "请启用 GitHub Actions 工作流");
        }
    };
    const workflows = [
        details.workflow,
        ...(
            github
                ? (
                    details.followUps ?? []
                )
                : []
        ),
    ];
    const followUpInputs: Record<string, FollowUpInputs> = {};
    const [baseline] = await Promise.all([
        required(
            getSourceVersion(source, commit, details),
            "INVALID_VERSION_FILE",
            "该分支缺少版本文件",
        ),
        ...workflows.map(verifyWorkflow),
        ...[...workflows, ...details.reusableWorkflows].map(async (name) => {
            const data = await required(
                api(source, "/contents/.github/workflows/" + name + "?ref=" + commit),
                "BUILD_WORKFLOW_MISSING",
                "该分支缺少工作流文件",
            );
            const fields = verifyWorkflowFile(
                data,
                name === details.workflow
                    ? "build"
                    : details.reusableWorkflows.includes(name)
                        ? "reusable"
                        : "followUp",
            );
            if (fields) {followUpInputs[name] = fields;}
        }),
    ]);
    return { source, commit, targets, details: { ...details, followUpInputs }, baseline };
}

export async function importProfile(
    projectId: string,
    input: z.infer<typeof connectionSchema>,
    actorUserId: string,
) {
    const { source, commit, targets, details, baseline } = await readProfile(input, actorUserId)
        .catch(
            (error) => {
                throw repositoryError(error);
            },
        );
    return getDb().transaction(async (tx) => {
        const [project] = await tx.select()
            .from(projects)
            .where(eq(projects.id, projectId))
            .for("update");
        if (!project) {
            throw invalid("项目不存在");
        }
        const { organizationId } = project;
        await tx
            .insert(projectTargets)
            .values(targets.map((t) => (
                { ...t, organizationId, projectId }
            )))
            .onConflictDoNothing();
        const rows = await tx.select()
            .from(projectTargets)
            .where(eq(projectTargets.projectId, projectId));
        const targetIds = rows
            .filter(
                (r) =>
                    r.delivery === "direct" &&
                    targets.some(
                        (t) =>
                    t.platform === r.platform &&
                    t.arch === r.arch &&
                    t.packageFormat === r.packageFormat,
                    ),
            )
            .map((t) => t.id)
            .sort();
        const profile: BuildProfile = {
            ...source,
            github: input.github,
            ...details,
            commit,
            baseline,
            targetIds,
        };
        const existing = await tx
            .select()
            .from(automationChannels)
            .innerJoin(channels, eq(automationChannels.channelId, channels.id))
            .where(eq(channels.projectId, projectId));
        for (const row of existing) {
            if (row.automation_channels.settings.enabled) {
                checkProfile(profile, row.channels.slug, row.automation_channels.settings);
            }
        }
        await tx.insert(buildProfiles).values({ projectId, profile }).onConflictDoUpdate({
            target: buildProfiles.projectId,
            set: { profile },
        });
        await recordAudit(tx, {
            organizationId,
            actorUserId,
            action: "automation.import",
            targetType: "project",
            targetId: projectId,
            metadata: { ...source, commit, github: input.github },
        });
        return profile;
    });
}
