"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { RoleBadge } from "@/components/role-badge";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import {
    ORG_ROLE_DESCRIPTIONS,
    ORG_ROLE_LABELS,
    type OrgRole,
    orgRoleValues,
} from "@/modules/access/roles";
import type { AccessRuleDto } from "@/modules/organizations/schemas";
import { PlusIcon, SearchIcon, TrashIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    IconButton,
    SegmentedControl,
    Select,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

const kindLabels: Record<AccessRuleDto["kind"], string> = {
    github_user: "GitHub 用户",
    github_org: "GitHub 组织",
    github_team: "GitHub Team",
};

function ruleTarget(rule: AccessRuleDto): string {
    if (rule.kind === "github_user") {
        return rule.githubUserId ?? "—";
    }
    if (rule.kind === "github_org") {
        return rule.githubOrgSlug ?? "—";
    }
    return `${rule.githubOrgSlug ?? "—"}/${rule.githubTeamSlug ?? "—"}`;
}

export function AccessRulesManager(
    {
        organizationId,
        rules,
        canManage,
    }: {
        organizationId: string;
        rules: AccessRuleDto[];
        canManage: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [kind, setKind] = useState<AccessRuleDto["kind"]>("github_team");
    const [githubUserId, setGithubUserId] = useState("");
    const [githubOrgSlug, setGithubOrgSlug] = useState("");
    const [githubTeamSlug, setGithubTeamSlug] = useState("");
    const [role, setRole] = useState<OrgRole>("viewer");
    const [deleteTarget, setDeleteTarget] = useState<AccessRuleDto | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [kindFilter, setKindFilter] = useState<"all" | AccessRuleDto["kind"]>("all");

    const targetValid =
        kind === "github_user"
            ? /^\d+$/.test(githubUserId.trim())
            : kind === "github_org"
                ? githubOrgSlug.trim().length > 0
                : githubOrgSlug.trim().length > 0 && githubTeamSlug.trim().length > 0;

    async function createRule() {
        if (!targetValid || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(`/api/v3/organizations/${organizationId}/access-rules`, {
                method: "POST",
                body: JSON.stringify({
                    kind,
                    role,
                    githubUserId: kind === "github_user"
                        ? githubUserId.trim()
                        : undefined,
                    githubOrgSlug: kind === "github_user"
                        ? undefined
                        : githubOrgSlug.trim(),
                    githubTeamSlug: kind === "github_team"
                        ? githubTeamSlug.trim()
                        : undefined,
                }),
            });
            showFlash("登录规则已添加", "success");
            setCreateOpen(false);
            setGithubUserId("");
            setGithubOrgSlug("");
            setGithubTeamSlug("");
            setRole("viewer");
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "添加规则失败");
        } finally {
            setPending(false);
        }
    }

    async function deleteRule() {
        if (!deleteTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/access-rules/${deleteTarget.id}`,
                { method: "DELETE" },
            );
            showFlash("登录规则已删除", "success");
            setDeleteTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "删除规则失败");
        } finally {
            setPending(false);
        }
    }

    const filteredRules = rules.filter((rule) => {
        if (kindFilter !== "all" && rule.kind !== kindFilter) {
            return false;
        }
        const value = query.trim().toLowerCase();
        return !value || ruleTarget(rule).toLowerCase().includes(value);
    });

    const columns: Column<AccessRuleDto>[] = [
        {
            id: "kind",
            header: "类型",
            renderCell: (rule) => kindLabels[rule.kind],
        },
        {
            id: "target",
            header: "目标",
            rowHeader: true,
            renderCell: (rule) => <code style={{ fontSize: 12 }}>{ruleTarget(rule)}</code>,
        },
        {
            id: "role",
            header: "映射角色",
            renderCell: (rule) => <RoleBadge role={rule.role}/>,
        },
        {
            id: "createdAt",
            header: "创建时间",
            renderCell: (rule) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(rule.createdAt)}
                </Text>
            ),
        },
    ];

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (rule) => (
                <IconButton
                    aria-label="删除登录规则"
                    title="删除登录规则"
                    icon={TrashIcon}
                    variant="invisible"
                    onClick={() => {
                        setError(null);
                        setDeleteTarget(rule);
                    }}
                />
            ),
        });
    }

    return (
        <>
            <ListToolbar
                filters={
                    <>
                        <TextInput
                            className="filter-bar-search"
                            aria-label="搜索登录规则"
                            leadingVisual={SearchIcon}
                            placeholder="搜索用户 ID、组织或 Team"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                        <Select
                            aria-label="按规则类型筛选"
                            value={kindFilter}
                            onChange={(event) =>
                                setKindFilter(event.target.value as "all" | AccessRuleDto["kind"])
                            }
                        >
                            <Select.Option value="all">全部类型</Select.Option>
                            <Select.Option value="github_user">GitHub 用户</Select.Option>
                            <Select.Option value="github_org">GitHub 组织</Select.Option>
                            <Select.Option value="github_team">GitHub Team</Select.Option>
                        </Select>
                        <Button
                            variant="invisible"
                            onClick={() => {
                                setQuery("");
                                setKindFilter("all");
                            }}
                        >
                            清除筛选
                        </Button>
                    </>
                }
                action={
                    canManage
                        ? (
                            <Button
                                variant="primary"
                                leadingVisual={PlusIcon}
                                onClick={() => {
                                    setError(null);
                                    setCreateOpen(true);
                                }}
                            >
                                新建规则
                            </Button>
                        )
                        : null
                }
            />
            <AdminDataTable
                ariaLabel="登录规则列表"
                data={filteredRules}
                columns={columns}
                emptyTitle={rules.length === 0
                    ? "还没有登录规则"
                    : "没有匹配的登录规则"}
                emptyDescription={
                    rules.length === 0
                        ? "除 Owner 白名单外，其他用户需要匹配至少一条规则才能登录。"
                        : "调整搜索或类型筛选。"
                }
            />

            {createOpen
                ? (
                    <FormDialog
                        title="新建登录规则"
                        subtitle="自动匹配 GitHub 身份并授予对应组织角色；若匹配多条规则，取最高权限角色。"
                        confirmLabel="创建规则"
                        pending={pending}
                        confirmDisabled={!targetValid}
                        width="xlarge"
                        onCancel={() => {
                            if (!pending) {
                                setCreateOpen(false);
                                setKind("github_team");
                                setGithubUserId("");
                                setGithubOrgSlug("");
                                setGithubTeamSlug("");
                                setRole("viewer");
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void createRule();
                        }}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <FormControl disabled={pending}>
                                <FormControl.Label>匹配类型</FormControl.Label>
                                <SegmentedControl
                                    aria-label="规则类型"
                                    fullWidth
                                    onChange={(index) => {
                                        if (pending) {
                                            return;
                                        }
                                        const kinds: AccessRuleDto["kind"][] = [
                                            "github_team",
                                            "github_org",
                                            "github_user",
                                        ];
                                        const nextKind = kinds[index];
                                        if (nextKind) {
                                            setKind(nextKind);
                                        }
                                    }}
                                >
                                    <SegmentedControl.Button selected={kind === "github_team"}>
                                        GitHub Team
                                    </SegmentedControl.Button>
                                    <SegmentedControl.Button selected={kind === "github_org"}>
                                        GitHub 组织
                                    </SegmentedControl.Button>
                                    <SegmentedControl.Button selected={kind === "github_user"}>
                                        GitHub 用户
                                    </SegmentedControl.Button>
                                </SegmentedControl>
                                <FormControl.Caption>
                                    {kind === "github_team"
                                        ? "授予指定 GitHub 组织下某个 Team 的全部成员访问权限。"
                                        : kind === "github_org"
                                            ? "授予加入指定 GitHub 组织的全部成员访问权限。"
                                            : "按 GitHub 数字 ID 精确授权单个账号登录访问。"}
                                </FormControl.Caption>
                            </FormControl>

                            {kind === "github_user"
                                ? (
                                    <FormControl disabled={pending}>
                                        <FormControl.Label>GitHub 数字 ID</FormControl.Label>
                                        <TextInput
                                            block
                                            inputMode="numeric"
                                            placeholder="例如 12345678"
                                            value={githubUserId}
                                            onChange={(event) => setGithubUserId(event.target.value)}
                                        />
                                        <FormControl.Caption>
                                            GitHub 账号的唯一数值 ID（非用户名）。
                                        </FormControl.Caption>
                                    </FormControl>
                                )
                                : kind === "github_org"
                                    ? (
                                        <FormControl disabled={pending}>
                                            <FormControl.Label>组织 slug</FormControl.Label>
                                            <TextInput
                                                block
                                                placeholder="acme"
                                                value={githubOrgSlug}
                                                onChange={(event) => setGithubOrgSlug(event.target.value)}
                                            />
                                            <FormControl.Caption>
                                                GitHub 组织 URL 中的短名，如 <code
                                                className="gh-code">github.com/acme</code> 中的 <code
                                                className="gh-code">acme</code>。
                                            </FormControl.Caption>
                                        </FormControl>
                                    )
                                    : (
                                        <div className="dialog-grid-2">
                                            <FormControl disabled={pending}>
                                                <FormControl.Label>组织 slug</FormControl.Label>
                                                <TextInput
                                                    block
                                                    placeholder="acme"
                                                    value={githubOrgSlug}
                                                    onChange={(event) => setGithubOrgSlug(event.target.value)}
                                                />
                                                <FormControl.Caption>
                                                    所属 GitHub 组织名称。
                                                </FormControl.Caption>
                                            </FormControl>
                                            <FormControl disabled={pending}>
                                                <FormControl.Label>Team slug</FormControl.Label>
                                                <TextInput
                                                    block
                                                    placeholder="release"
                                                    value={githubTeamSlug}
                                                    onChange={(event) => setGithubTeamSlug(event.target.value)}
                                                />
                                                <FormControl.Caption>
                                                    Team 页面 URL 中的短名。
                                                </FormControl.Caption>
                                            </FormControl>
                                        </div>
                                    )}

                            <FormControl disabled={pending}>
                                <FormControl.Label>映射角色</FormControl.Label>
                                <Select
                                    block
                                    value={role}
                                    onChange={(event) => setRole(event.target.value as OrgRole)}
                                >
                                    {orgRoleValues.map((value) => (
                                        <Select.Option key={value} value={value}>
                                            {ORG_ROLE_LABELS[value]}
                                        </Select.Option>
                                    ))}
                                </Select>
                                <FormControl.Caption>
                                    {ORG_ROLE_DESCRIPTIONS[role]}
                                </FormControl.Caption>
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {deleteTarget
                ? (
                    <ConfirmDialog
                        title="删除登录规则"
                        confirmLabel="删除"
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setDeleteTarget(null);
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void deleteRule();
                        }}
                    >
                        {error
                            ? <Banner variant="critical" title={error}/>
                            : null}
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">规则类型</span>
                                <span
                                    className="gh-dialog-kv-value">{kindLabels[deleteTarget.kind]}</span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">匹配目标</span>
                                <span className="gh-dialog-kv-value">
                                    <code className="gh-code">{ruleTarget(deleteTarget)}</code>
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">映射角色</span>
                                <span className="gh-dialog-kv-value">
                                    <RoleBadge role={deleteTarget.role}/>
                                </span>
                            </div>
                        </div>
                        <Text>
                            删除后，仅通过此规则获得授权的用户下次登录时将不再自动获取对应角色。
                        </Text>
                    </ConfirmDialog>
                )
                : null}
        </>
    );
}
