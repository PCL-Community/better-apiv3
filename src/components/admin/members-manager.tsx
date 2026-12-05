"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { EmptyState } from "@/components/admin/empty-state";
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
import type { MemberDto } from "@/modules/organizations/schemas";
import { KebabHorizontalIcon, PlusIcon, SearchIcon } from "@primer/octicons-react";
import {
    ActionList,
    ActionMenu,
    Avatar,
    Banner,
    Button,
    FormControl,
    Label,
    Select,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

type MemberRow = MemberDto & { id: string };

export function MembersManager(
    {
        organizationId,
        members,
        canManage,
    }: {
        organizationId: string;
        members: MemberDto[];
        canManage: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [addOpen, setAddOpen] = useState(false);
    const [githubId, setGithubId] = useState("");
    const [addRole, setAddRole] = useState<OrgRole>("viewer");
    const [roleTarget, setRoleTarget] = useState<MemberDto | null>(null);
    const [roleValue, setRoleValue] = useState<OrgRole>("viewer");
    const [disableTarget, setDisableTarget] = useState<MemberDto | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [roleFilter, setRoleFilter] = useState<"all" | OrgRole>("all");
    const [statusFilter, setStatusFilter] = useState<"all" | "active" | "disabled">("all");

    async function addMember() {
        if (pending) {
            return;
        }
        if (!/^\d+$/.test(githubId.trim())) {
            setError("请填写 GitHub 数字 ID");
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(`/api/v3/organizations/${organizationId}/members`, {
                method: "POST",
                body: JSON.stringify({ githubId: githubId.trim(), role: addRole }),
            });
            showFlash("成员已添加", "success");
            setAddOpen(false);
            setGithubId("");
            setAddRole("viewer");
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "添加成员失败");
        } finally {
            setPending(false);
        }
    }

    async function updateRole() {
        if (!roleTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/members/${roleTarget.userId}`,
                { method: "PATCH", body: JSON.stringify({ role: roleValue }) },
            );
            showFlash("成员角色已更新", "success");
            setRoleTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "更新角色失败");
        } finally {
            setPending(false);
        }
    }

    async function toggleDisabled() {
        if (!disableTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const nextDisabled = !disableTarget.disabledAt;
            await apiFetch(
                `/api/v3/organizations/${organizationId}/members/${disableTarget.userId}`,
                { method: "PATCH", body: JSON.stringify({ disabled: nextDisabled }) },
            );
            showFlash(nextDisabled
                ? "成员已禁用"
                : "成员已恢复", "success");
            setDisableTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "更新成员状态失败");
        } finally {
            setPending(false);
        }
    }

    const rows: MemberRow[] = members.map((member) => (
        { ...member, id: member.userId }
    ));
    const filteredRows = rows.filter((member) => {
        const value = query.trim().toLowerCase();
        return value
               && !member.name.toLowerCase().includes(value)
               && !member.email.toLowerCase().includes(value) || roleFilter !== "all"
               && member.effectiveRole !== roleFilter || statusFilter === "active"
               && member.disabledAt
            ? false
            : !(
                statusFilter === "disabled" && !member.disabledAt
            );
    });

    const columns: Column<MemberRow>[] = [
        {
            id: "member",
            header: "成员",
            rowHeader: true,
            renderCell: (member) => (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
          {member.image
              ? (
                  <Avatar src={member.image} alt="" size={28}/>
              )
              : (
                  <span
                      style={{
                          width: 28,
                          height: 28,
                          borderRadius: "50%",
                          background: "var(--bgColor-neutral-muted)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize: 12,
                          fontWeight: 600,
                      }}
                  >
              {member.name.slice(0, 1).toUpperCase()}
            </span>
              )}
                    <span style={{ display: "grid", gap: 2 }}>
            <Text weight="semibold">{member.name}</Text>
            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
              {member.email}
            </Text>
          </span>
        </span>
            ),
        },
        {
            id: "explicitRole",
            header: "显式角色",
            renderCell: (member) =>
                member.explicitRole
                    ? (
                        <RoleBadge role={member.explicitRole}/>
                    )
                    : (
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            未设置
                        </Text>
                    ),
        },
        {
            id: "grantRoles",
            header: "GitHub 授权",
            renderCell: (member) =>
                member.grantRoles.length === 0
                    ? (
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            —
                        </Text>
                    )
                    : (
                        <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
            {member.grantRoles.map((role) => (
                <Label key={role} variant="accent">
                    {ORG_ROLE_LABELS[role]}
                </Label>
            ))}
          </span>
                    ),
        },
        {
            id: "effectiveRole",
            header: "有效角色",
            renderCell: (member) => <RoleBadge role={member.effectiveRole}/>,
        },
        {
            id: "status",
            header: "状态",
            renderCell: (member) => (
                <Label variant={member.disabledAt
                    ? "danger"
                    : "success"}>
                    {member.disabledAt
                        ? "已禁用"
                        : "正常"}
                </Label>
            ),
        },
        {
            id: "lastVerifiedAt",
            header: "最后验证",
            renderCell: (member) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(member.lastVerifiedAt)}
                </Text>
            ),
        },
    ];

    function renderActions(member: MemberRow) {
        return (
            <ActionMenu>
                <ActionMenu.Anchor>
                    <Button
                        variant="invisible"
                        aria-label={`管理 ${member.name}`}
                        leadingVisual={KebabHorizontalIcon}
                    />
                </ActionMenu.Anchor>
                <ActionMenu.Overlay>
                    <ActionList>
                        <ActionList.Item
                            onSelect={() => {
                                setRoleValue(member.explicitRole ?? "viewer");
                                setRoleTarget(member);
                                setError(null);
                            }}
                        >
                            修改角色
                        </ActionList.Item>
                        <ActionList.Divider/>
                        <ActionList.Item
                            variant="danger"
                            onSelect={() => {
                                setDisableTarget(member);
                                setError(null);
                            }}
                        >
                            {member.disabledAt
                                ? "恢复成员"
                                : "禁用成员"}
                        </ActionList.Item>
                    </ActionList>
                </ActionMenu.Overlay>
            </ActionMenu>
        );
    }

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: renderActions,
        });
    }

    return (
        <>
            <ListToolbar
                filters={
                    <>
                        <TextInput
                            className="filter-bar-search"
                            aria-label="搜索成员"
                            leadingVisual={SearchIcon}
                            placeholder="搜索姓名或邮箱"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                        <Select
                            aria-label="按角色筛选"
                            value={roleFilter}
                            onChange={(event) => setRoleFilter(event.target.value as "all" | OrgRole)}
                        >
                            <Select.Option value="all">全部角色</Select.Option>
                            {orgRoleValues.map((role) => (
                                <Select.Option key={role} value={role}>
                                    {ORG_ROLE_LABELS[role]}
                                </Select.Option>
                            ))}
                        </Select>
                        <Select
                            aria-label="按状态筛选"
                            value={statusFilter}
                            onChange={(event) =>
                                setStatusFilter(event.target.value as "all" | "active" | "disabled")
                            }
                        >
                            <Select.Option value="all">全部状态</Select.Option>
                            <Select.Option value="active">正常</Select.Option>
                            <Select.Option value="disabled">已禁用</Select.Option>
                        </Select>
                        <Button
                            variant="invisible"
                            onClick={() => {
                                setQuery("");
                                setRoleFilter("all");
                                setStatusFilter("all");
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
                                    setAddOpen(true);
                                }}
                            >
                                添加成员
                            </Button>
                        )
                        : null
                }
            />
            <div className="desktop-only">
                <AdminDataTable
                    ariaLabel="成员列表"
                    data={filteredRows}
                    columns={columns}
                    getRowId={(member) => member.userId}
                    emptyTitle={members.length === 0
                        ? "还没有成员"
                        : "没有匹配的成员"}
                    emptyDescription={
                        members.length === 0
                            ? "通过 GitHub 数字 ID 添加已经登录过的账号。"
                            : "调整搜索、角色或状态筛选。"
                    }
                />
            </div>
            <div className="mobile-only">
                <div style={{ display: "grid", gap: 8 }}>
                    {filteredRows.length === 0
                        ? (
                            <EmptyState
                                variant="plain"
                                title={members.length === 0
                                    ? "还没有成员"
                                    : "没有匹配的成员"}
                                description={
                                    members.length === 0
                                        ? "通过 GitHub 数字 ID 添加已经登录过的账号。"
                                        : "调整搜索、角色或状态筛选。"
                                }
                            />
                        )
                        : (
                            <div className="mobile-card-list">
                                {filteredRows.map((member) => (
                                    <div key={member.userId} className="mobile-card-row">
                                        <div style={{
                                            display: "flex",
                                            alignItems: "center",
                                            gap: 8,
                                        }}>
                                            {member.image
                                                ? (
                                                    <Avatar src={member.image} alt="" size={28}/>
                                                )
                                                : (
                                                    <span
                                                        style={{
                                                            width: 28,
                                                            height: 28,
                                                            borderRadius: "50%",
                                                            background: "var(--bgColor-neutral-muted)",
                                                            display: "inline-flex",
                                                            alignItems: "center",
                                                            justifyContent: "center",
                                                            fontSize: 12,
                                                            fontWeight: 600,
                                                        }}
                                                    >
                        {member.name.slice(0, 1).toUpperCase()}
                      </span>
                                                )}
                                            <div style={{ minWidth: 0 }}>
                                                <Text weight="semibold">{member.name}</Text>
                                                <br/>
                                                <Text size="small"
                                                      style={{ color: "var(--fgColor-muted)" }}>
                                                    {member.email}
                                                </Text>
                                            </div>
                                        </div>
                                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                            <RoleBadge role={member.effectiveRole}/>
                                            <Label variant={member.disabledAt
                                                ? "danger"
                                                : "success"}>
                                                {member.disabledAt
                                                    ? "已禁用"
                                                    : "正常"}
                                            </Label>
                                        </div>
                                        {canManage
                                            ? <div>{renderActions(member)}</div>
                                            : null}
                                    </div>
                                ))}
                            </div>
                        )}
                </div>
            </div>

            {addOpen
                ? (
                    <FormDialog
                        title="添加成员"
                        subtitle="按 GitHub 数字 ID 直接授予组织角色；该账号需至少登录过本平台一次。"
                        confirmLabel="添加成员"
                        pending={pending}
                        confirmDisabled={!/^\d+$/.test(githubId.trim())}
                        onCancel={() => {
                            if (!pending) {
                                setAddOpen(false);
                                setGithubId("");
                                setAddRole("viewer");
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void addMember();
                        }}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <FormControl disabled={pending}>
                                <FormControl.Label>GitHub 数字 ID</FormControl.Label>
                                <TextInput
                                    block
                                    inputMode="numeric"
                                    placeholder="例如 12345678"
                                    value={githubId}
                                    onChange={(event) => setGithubId(event.target.value)}
                                />
                                <FormControl.Caption>
                                    GitHub 账号的唯一数值 ID（非用户名），可在 GitHub API 用户信息中查询。
                                </FormControl.Caption>
                            </FormControl>
                            <FormControl disabled={pending}>
                                <FormControl.Label>角色</FormControl.Label>
                                <Select
                                    block
                                    value={addRole}
                                    onChange={(event) => setAddRole(event.target.value as OrgRole)}
                                >
                                    {orgRoleValues.map((role) => (
                                        <Select.Option key={role} value={role}>
                                            {ORG_ROLE_LABELS[role]}
                                        </Select.Option>
                                    ))}
                                </Select>
                                <FormControl.Caption>
                                    {ORG_ROLE_DESCRIPTIONS[addRole]}
                                </FormControl.Caption>
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {roleTarget
                ? (
                    <FormDialog
                        title="修改成员角色"
                        subtitle="调整该成员的显式组织角色；最终权限取显式角色与登录规则授权的较高者。"
                        confirmLabel="保存角色"
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setRoleTarget(null);
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void updateRole();
                        }}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="gh-dialog-summary">
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">成员</span>
                                    <span className="gh-dialog-kv-value">{roleTarget.name}</span>
                                </div>
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">邮箱</span>
                                    <span className="gh-dialog-kv-value">{roleTarget.email}</span>
                                </div>
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">当前生效角色</span>
                                    <span className="gh-dialog-kv-value">
                                        <RoleBadge role={roleTarget.effectiveRole}/>
                                    </span>
                                </div>
                            </div>
                            <FormControl disabled={pending}>
                                <FormControl.Label>显式角色</FormControl.Label>
                                <Select
                                    block
                                    value={roleValue}
                                    onChange={(event) => setRoleValue(event.target.value as OrgRole)}
                                >
                                    {orgRoleValues.map((role) => (
                                        <Select.Option key={role} value={role}>
                                            {ORG_ROLE_LABELS[role]}
                                        </Select.Option>
                                    ))}
                                </Select>
                                <FormControl.Caption>
                                    {ORG_ROLE_DESCRIPTIONS[roleValue]}
                                </FormControl.Caption>
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {disableTarget
                ? (
                    <ConfirmDialog
                        title={disableTarget.disabledAt
                            ? "恢复成员访问"
                            : "禁用成员访问"}
                        confirmLabel={disableTarget.disabledAt
                            ? "恢复访问"
                            : "确认禁用"}
                        confirmButtonType={disableTarget.disabledAt
                            ? "primary"
                            : "danger"}
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setDisableTarget(null);
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void toggleDisabled();
                        }}
                    >
                        {error
                            ? <Banner variant="critical" title={error}/>
                            : null}
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">成员</span>
                                <span className="gh-dialog-kv-value">{disableTarget.name}</span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">当前角色</span>
                                <span className="gh-dialog-kv-value">
                                    <RoleBadge role={disableTarget.effectiveRole}/>
                                </span>
                            </div>
                        </div>
                        <Text>
                            {disableTarget.disabledAt
                                ? "恢复后，该成员将立即重新获得通过此组织访问管理后台的权限。"
                                : "禁用后，该成员将无法再通过此组织访问后台（组织内最后一位所有者不可禁用）。"}
                        </Text>
                    </ConfirmDialog>
                )
                : null}
        </>
    );
}
