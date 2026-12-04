"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { LabeledToggle } from "@/components/admin/labeled-toggle";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";
import type { CredentialDto, LobbyServiceDto } from "@/modules/lobby/schemas";
import { CopyIcon, PlusIcon, TrashIcon } from "@primer/octicons-react";
import { Banner, Button, FormControl, IconButton, Label, Text, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

const STATUS_LABELS: Record<string, string> = {
    operational: "正常",
    degraded: "降级",
    maintenance: "维护中",
    unavailable: "不可用",
    unknown: "未知 / 暂无有效观测",
};

type PublicServiceStatus = {
    status: string;
    reason: string | null;
    observedAt: string | null;
    validUntil: string | null;
};

export function ServiceDetail(
    {
        organizationId,
        projectId,
        service,
        credentials,
        status,
        canManage,
        canManageCredentials,
    }: {
        organizationId: string;
        projectId: string;
        service: LobbyServiceDto;
        credentials: CredentialDto[];
        status: PublicServiceStatus | null;
        canManage: boolean;
        canManageCredentials: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [issuedToken, setIssuedToken] = useState<string | null>(null);
    const [revokeTarget, setRevokeTarget] = useState<CredentialDto | null>(null);
    const [pending, setPending] = useState(false);
    const [togglePending, setTogglePending] = useState(false);
    const [maintenanceValue, setMaintenanceValue] = useState(service.maintenance);
    const [error, setError] = useState<string | null>(null);

    async function toggleMaintenance() {
        if (togglePending) {
            return;
        }
        const next = !maintenanceValue;
        setMaintenanceValue(next);
        setTogglePending(true);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/lobby/services/${service.id}`,
                {
                    method: "PATCH",
                    body: JSON.stringify({ maintenance: next }),
                },
            );
            showFlash("维护状态已更新", "success");
            router.refresh();
        } catch (submitError) {
            setMaintenanceValue(service.maintenance);
            showFlash(submitError instanceof Error
                ? submitError.message
                : "更新失败", "danger");
        } finally {
            setTogglePending(false);
        }
    }

    async function createCredential() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const created = await apiFetch<CredentialDto & { token: string }>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/lobby/services/${service.id}/credentials`,
                { method: "POST", body: JSON.stringify({}) },
            );
            setIssuedToken(created.token);
            setCreateOpen(false);
            showFlash("凭证已创建，token 只显示一次", "success");
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "创建凭证失败");
        } finally {
            setPending(false);
        }
    }

    async function revokeCredential() {
        if (!revokeTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/lobby/services/${service.id}/credentials/${revokeTarget.id}`,
                { method: "DELETE" },
            );
            showFlash("凭证已撤销", "success");
            setRevokeTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "撤销凭证失败");
        } finally {
            setPending(false);
        }
    }

    const columns: Column<CredentialDto>[] = [
        {
            id: "tokenPrefix",
            header: "前缀",
            rowHeader: true,
            renderCell: (credential) => (
                <code style={{ fontSize: 12 }}>{credential.tokenPrefix}…</code>
            ),
        },
        {
            id: "createdAt",
            header: "创建时间",
            renderCell: (credential) => (
                <Text size="small">{formatDateTime(credential.createdAt)}</Text>
            ),
        },
        {
            id: "expiresAt",
            header: "过期时间",
            renderCell: (credential) => (
                <Text size="small">{credential.expiresAt
                    ? formatDateTime(credential.expiresAt)
                    : "长期"}</Text>
            ),
        },
        {
            id: "lastUsedAt",
            header: "最后使用",
            renderCell: (credential) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(credential.lastUsedAt)}
                </Text>
            ),
        },
        {
            id: "status",
            header: "状态",
            renderCell: (credential) => (
                <Label variant={credential.revokedAt
                    ? "danger"
                    : "success"}>
                    {credential.revokedAt
                        ? "已撤销"
                        : "有效"}
                </Label>
            ),
        },
    ];

    if (canManageCredentials) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (credential) =>
                credential.revokedAt
                    ? null
                    : (
                        <IconButton
                            aria-label="撤销凭证"
                            title="撤销凭证"
                            icon={TrashIcon}
                            variant="invisible"
                            onClick={() => {
                                setError(null);
                                setRevokeTarget(credential);
                            }}
                        />
                    ),
        });
    }

    return (
        <div style={{ display: "grid", gap: 16 }}>
            {issuedToken
                ? (
                    <Banner
                        variant="warning"
                        title="新凭证只显示一次"
                        description={
                            <span style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 8,
                                flexWrap: "wrap",
                            }}>
              <code style={{ wordBreak: "break-all" }}>{issuedToken}</code>
              <Button
                  size="small"
                  leadingVisual={CopyIcon}
                  onClick={async () => {
                      if (await copyText(issuedToken)) {
                          showFlash("凭证已复制", "success");
                      } else {
                          showFlash("复制失败，请允许剪贴板权限后重试", "danger");
                      }
                  }}
              >
                复制
              </Button>
            </span>
                        }
                        onDismiss={() => setIssuedToken(null)}
                    />
                )
                : null}

            <div
                style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                    gap: 12,
                }}
            >
                <div
                    style={{
                        padding: 16,
                        border: "1px solid var(--borderColor-default)",
                        borderRadius: "var(--borderRadius-medium)",
                        display: "grid",
                        gap: 8,
                    }}
                >
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        当前状态
                    </Text>
                    <div style={{ justifySelf: "start" }}>
                        <Label
                            variant={
                                status?.status === "operational"
                                    ? "success"
                                    : status?.status === "degraded" || status?.status
                                      === "maintenance"
                                        ? "attention"
                                        : status?.status === "unavailable"
                                            ? "danger"
                                            : "secondary"
                            }
                        >
                            {STATUS_LABELS[status?.status ?? "unknown"] ?? "未知"}
                        </Label>
                    </div>
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        观测 {formatDateTime(status?.observedAt)} ·
                        有效至 {formatDateTime(status?.validUntil)}
                    </Text>
                    {status?.reason
                        ? <Text size="small">{status.reason}</Text>
                        : null}
                </div>

                <div
                    style={{
                        padding: 16,
                        border: "1px solid var(--borderColor-default)",
                        borderRadius: "var(--borderRadius-medium)",
                        display: "grid",
                        gap: 8,
                    }}
                >
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        维护状态
                    </Text>
                    <LabeledToggle
                        id="service-maintenance"
                        label="维护状态"
                        checked={maintenanceValue}
                        disabled={!canManage}
                        pending={togglePending}
                        onChange={() => {
                            void toggleMaintenance();
                        }}
                    />
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        过期阈值 {service.staleAfterSeconds}s
                    </Text>
                </div>
            </div>

            {canManageCredentials
                ? (
                    <AdminDataTable
                        title="服务凭证"
                        data={credentials}
                        columns={columns}
                        actions={
                            <Button
                                variant="primary"
                                leadingVisual={PlusIcon}
                                onClick={() => {
                                    setError(null);
                                    setCreateOpen(true);
                                }}
                            >
                                创建凭证
                            </Button>
                        }
                        emptyTitle="还没有凭证"
                        emptyDescription="创建凭证后，把 token 配置到大厅服务端。"
                    />
                )
                : (
                    <Banner
                        variant="info"
                        title="没有查看凭证的权限"
                    />
                )}

            {createOpen
                ? (
                    <FormDialog
                        title="创建服务凭证"
                        confirmLabel="创建"
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setCreateOpen(false);
                            }
                        }}
                        onConfirm={() => {
                            void createCredential();
                        }}
                    >
                        <div style={{ display: "grid", gap: 16 }}>
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <FormControl disabled>
                                <FormControl.Label>允许动作</FormControl.Label>
                                <TextInput block value="heartbeat"/>
                                <FormControl.Caption>P2 只允许上报心跳。</FormControl.Caption>
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {revokeTarget
                ? (
                    <ConfirmDialog
                        title="撤销凭证"
                        confirmLabel="撤销"
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setRevokeTarget(null);
                            }
                        }}
                        onConfirm={() => {
                            void revokeCredential();
                        }}
                    >
                        {error
                            ? <Banner variant="critical" title={error}/>
                            : null}
                        <Text>撤销后，使用该 token 的心跳会立即返回 401。</Text>
                    </ConfirmDialog>
                )
                : null}
        </div>
    );
}
