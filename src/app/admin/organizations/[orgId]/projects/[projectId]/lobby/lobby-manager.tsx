"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { DialogOptionRow } from "@/components/admin/dialog-option-row";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { LabeledToggle } from "@/components/admin/labeled-toggle";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { apiFetch } from "@/lib/api";
import type { LobbyServiceDto } from "@/modules/lobby/schemas";
import { KeyIcon, PlusIcon, TrashIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    IconButton,
    Label,
    Link,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function LobbyManager(
    {
        organizationId,
        projectId,
        services,
        canManage,
        canManageCredentials,
    }: {
        organizationId: string;
        projectId: string;
        services: LobbyServiceDto[];
        canManage: boolean;
        canManageCredentials: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [slug, setSlug] = useState("");
    const [name, setName] = useState("");
    const [critical, setCritical] = useState(true);
    const [staleAfterSeconds, setStaleAfterSeconds] = useState(90);
    const [deleteTarget, setDeleteTarget] = useState<LobbyServiceDto | null>(null);
    const [pending, setPending] = useState(false);
    const [pendingToggles, setPendingToggles] = useState<Record<string, boolean>>({});
    const [toggleValues, setToggleValues] = useState<Record<string, boolean>>({});
    const [error, setError] = useState<string | null>(null);

    async function createService() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/lobby/services`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        slug: slug.trim(),
                        name: name.trim(),
                        critical,
                        staleAfterSeconds,
                    }),
                },
            );
            showFlash("大厅服务已创建", "success");
            setCreateOpen(false);
            setSlug("");
            setName("");
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "创建服务失败");
        } finally {
            setPending(false);
        }
    }

    async function toggleMaintenance(service: LobbyServiceDto) {
        if (pendingToggles[service.id]) {
            return;
        }
        const next = !(
            toggleValues[service.id] ?? service.maintenance
        );
        setToggleValues((current) => (
            { ...current, [service.id]: next }
        ));
        setPendingToggles((current) => (
            { ...current, [service.id]: true }
        ));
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
            setToggleValues((current) => {
                const nextValues = { ...current };
                delete nextValues[service.id];
                return nextValues;
            });
            showFlash(submitError instanceof Error
                ? submitError.message
                : "更新失败", "danger");
        } finally {
            setPendingToggles((current) => {
                const nextPending = { ...current };
                delete nextPending[service.id];
                return nextPending;
            });
        }
    }

    async function deleteService() {
        if (!deleteTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/lobby/services/${deleteTarget.id}`,
                { method: "DELETE" },
            );
            showFlash("大厅服务已删除", "success");
            setDeleteTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "删除服务失败");
        } finally {
            setPending(false);
        }
    }

    const columns: Column<LobbyServiceDto>[] = [
        {
            id: "name",
            header: "服务",
            rowHeader: true,
            renderCell: (service) => (
                <Link
                    href={`/admin/organizations/${organizationId}/projects/${projectId}/lobby/${service.id}`}
                >
                    {service.name}
                </Link>
            ),
        },
        {
            id: "slug",
            header: "slug",
            renderCell: (service) => <code style={{ fontSize: 12 }}>{service.slug}</code>,
        },
        {
            id: "critical",
            header: "关键",
            renderCell: (service) =>
                service.critical
                    ? <Label variant="attention">关键</Label>
                    : <Label>普通</Label>,
        },
        {
            id: "maintenance",
            header: "维护",
            renderCell: (service) => (
                <LabeledToggle
                    id={`service-maintenance-${service.id}`}
                    label={`维护 ${service.name}`}
                    checked={toggleValues[service.id] ?? service.maintenance}
                    disabled={!canManage}
                    pending={pendingToggles[service.id]}
                    onChange={() => {
                        void toggleMaintenance(service);
                    }}
                />
            ),
        },
        {
            id: "staleAfterSeconds",
            header: "过期阈值",
            renderCell: (service) => `${service.staleAfterSeconds}s`,
        },
    ];

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (service) => (
                <span style={{ display: "inline-flex", gap: 4 }}>
          <IconButton
              aria-label="管理凭证"
              title="管理凭证"
              icon={KeyIcon}
              variant="invisible"
              disabled={!canManageCredentials}
              onClick={() => {
                  router.push(
                      `/admin/organizations/${organizationId}/projects/${projectId}/lobby/${service.id}`,
                  );
              }}
          />
          <IconButton
              aria-label="删除服务"
              title="删除服务"
              icon={TrashIcon}
              variant="invisible"
              onClick={() => {
                  setError(null);
                  setDeleteTarget(service);
              }}
          />
        </span>
            ),
        });
    }

    return (
        <>
            <div style={{ display: "grid", gap: 16 }}>
                <ListToolbar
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
                                    添加服务
                                </Button>
                            )
                            : null
                    }
                />
                <AdminDataTable
                    ariaLabel="大厅服务列表"
                    data={services}
                    columns={columns}
                    emptyTitle="还没有大厅服务"
                    emptyDescription="先创建一个服务，再生成凭证交给服务端上报心跳。"
                />
            </div>

            {createOpen
                ? (
                    <FormDialog
                        title="添加大厅服务"
                        subtitle="登记后端服务节点后，可签发心跳凭证用于公开状态页监控。"
                        confirmLabel="添加服务"
                        pending={pending}
                        confirmDisabled={!slug.trim() || !name.trim()}
                        onCancel={() => {
                            if (!pending) {
                                setCreateOpen(false);
                                setSlug("");
                                setName("");
                                setCritical(true);
                                setStaleAfterSeconds(90);
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void createService();
                        }}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="dialog-grid-2">
                                <FormControl disabled={pending}>
                                    <FormControl.Label>服务标识（slug）</FormControl.Label>
                                    <TextInput
                                        block
                                        value={slug}
                                        placeholder="auth"
                                        onChange={(event) => setSlug(event.target.value.toLowerCase())}
                                    />
                                    <FormControl.Caption>
                                        用于心跳接口路径，仅小写字母、数字和连字符。
                                    </FormControl.Caption>
                                </FormControl>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>显示名称</FormControl.Label>
                                    <TextInput
                                        block
                                        value={name}
                                        placeholder="认证服务"
                                        onChange={(event) => setName(event.target.value)}
                                    />
                                    <FormControl.Caption>
                                        展示在管理后台与状态页中。
                                    </FormControl.Caption>
                                </FormControl>
                            </div>
                            <FormControl disabled={pending}>
                                <FormControl.Label>离线判定阈值（秒）</FormControl.Label>
                                <TextInput
                                    block
                                    type="number"
                                    min={10}
                                    value={String(staleAfterSeconds)}
                                    onChange={(event) => setStaleAfterSeconds(Number(event.target.value))}
                                />
                                <FormControl.Caption>
                                    超过该时长未收到有效心跳时，服务状态将被判定为不可用（推荐 60–180
                                    秒）。
                                </FormControl.Caption>
                            </FormControl>
                            <div className="gh-dialog-option-list">
                                <DialogOptionRow
                                    title="标记为关键服务"
                                    description="关键服务异常或超时离线时，会将整体大厅状态标记为降级或不可用。"
                                    checked={critical}
                                    disabled={pending}
                                    onChange={setCritical}
                                />
                            </div>
                        </div>
                    </FormDialog>
                )
                : null}

            {deleteTarget
                ? (
                    <ConfirmDialog
                        title="删除大厅服务"
                        confirmLabel="删除"
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setDeleteTarget(null);
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void deleteService();
                        }}
                    >
                        {error
                            ? <Banner variant="critical" title={error}/>
                            : null}
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">服务名称</span>
                                <span className="gh-dialog-kv-value">{deleteTarget.name}</span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">服务标识</span>
                                <span className="gh-dialog-kv-value">
                                    <code className="gh-code">{deleteTarget.slug}</code>
                                </span>
                            </div>
                        </div>
                        <Text>
                            删除该服务会同时吊销并清除其关联的所有心跳凭证，此操作不可恢复。
                        </Text>
                    </ConfirmDialog>
                )
                : null}
        </>
    );
}
