"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { RoleBadge } from "@/components/role-badge";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { ORG_ROLE_LABELS, type OrgRole, orgRoleValues } from "@/modules/access/roles";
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
                        <div style={{ display: "grid", gap: 16 }}>
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <FormControl disabled={pending}>
                                <FormControl.Label>规则类型</FormControl.Label>
                                <SegmentedControl aria-label="规则类型">
                                    <SegmentedControl.Button
                                        selected={kind === "github_team"}
                                        onClick={() => setKind("github_team")}
                                        disabled={pending}
                                    >
                                        GitHub Team
                                    </SegmentedControl.Button>
                                    <SegmentedControl.Button
                                        selected={kind === "github_org"}
                                        onClick={() => setKind("github_org")}
                                        disabled={pending}
                                    >
                                        GitHub 组织
                                    </SegmentedControl.Button>
                                    <SegmentedControl.Button
                                        selected={kind === "github_user"}
                                        onClick={() => setKind("github_user")}
                                        disabled={pending}
                                    >
                                        GitHub 用户
                                    </SegmentedControl.Button>
                                </SegmentedControl>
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
                                        </FormControl>
                                        <FormControl disabled={pending || kind !== "github_team"}>
                                            <FormControl.Label>Team slug</FormControl.Label>
                                            <TextInput
                                                block
                                                placeholder="release"
                                                value={githubTeamSlug}
                                                onChange={(event) => setGithubTeamSlug(event.target.value)}
                                            />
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
                            }
                        }}
                        onConfirm={() => {
                            void deleteRule();
                        }}
                    >
                        {error
                            ? <Banner variant="critical" title={error}/>
                            : null}
                        <Text>
                            删除 {kindLabels[deleteTarget.kind]} 规则 {ruleTarget(deleteTarget)}？匹配该规则的
                            用户下次登录时将不再获得授权。
                        </Text>
                    </ConfirmDialog>
                )
                : null}
        </>
    );
}
