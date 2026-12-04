"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { LabeledCheckbox } from "@/components/admin/labeled-checkbox";
import { LabeledToggle } from "@/components/admin/labeled-toggle";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import type { StorageMirrorDto } from "@/modules/mirrors/schemas";
import { CopyIcon, PencilIcon, PlusIcon, TrashIcon } from "@primer/octicons-react";
import { Banner, Button, FormControl, IconButton, Select, Text, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

type MirrorKind = "s3" | "ftp" | "http";

type FormState = {
    name: string;
    kind: MirrorKind;
    endpoint: string;
    publicBaseUrl: string;
    groupName: string;
    priority: number;
    required: boolean;
    enabled: boolean;
};

const EMPTY_FORM: FormState = {
    name: "",
    kind: "ftp",
    endpoint: "",
    publicBaseUrl: "",
    groupName: "global",
    priority: 100,
    required: false,
    enabled: true,
};

function toForm(mirror: StorageMirrorDto): FormState {
    return {
        name: mirror.name,
        kind: mirror.kind,
        endpoint: mirror.endpoint ?? "",
        publicBaseUrl: mirror.publicBaseUrl,
        groupName: mirror.groupName,
        priority: mirror.priority,
        required: mirror.required,
        enabled: mirror.enabled,
    };
}

export function MirrorManager({
                                  organizationId,
                                  projectId,
                                  mirrors,
                                  canManage,
                              }: {
    organizationId: string;
    projectId: string;
    mirrors: StorageMirrorDto[];
    canManage: boolean;
}) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [formOpen, setFormOpen] = useState(false);
    const [editing, setEditing] = useState<StorageMirrorDto | null>(null);
    const [form, setForm] = useState<FormState>(EMPTY_FORM);
    const [deleteTarget, setDeleteTarget] = useState<StorageMirrorDto | null>(null);
    const [pending, setPending] = useState(false);
    const [pendingToggles, setPendingToggles] = useState<Record<string, boolean>>({});
    const [toggleValues, setToggleValues] = useState<Record<string, boolean>>({});
    const [error, setError] = useState<string | null>(null);

    function openCreate() {
        setEditing(null);
        setForm(EMPTY_FORM);
        setError(null);
        setFormOpen(true);
    }

    function openEdit(mirror: StorageMirrorDto) {
        setEditing(mirror);
        setForm(toForm(mirror));
        setError(null);
        setFormOpen(true);
    }

    async function submitForm() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const body = {
                name: form.name.trim(),
                kind: form.kind,
                endpoint: form.endpoint.trim() || null,
                publicBaseUrl: form.publicBaseUrl.trim(),
                groupName: form.groupName.trim(),
                priority: form.priority,
                required: form.required,
                enabled: form.enabled,
            };
            if (editing) {
                await apiFetch(
                    `/api/v3/organizations/${organizationId}/projects/${projectId}/mirrors/${editing.id}`,
                    { method: "PATCH", body: JSON.stringify(body) },
                );
                showFlash("镜像已更新", "success");
            } else {
                await apiFetch(
                    `/api/v3/organizations/${organizationId}/projects/${projectId}/mirrors`,
                    { method: "POST", body: JSON.stringify(body) },
                );
                showFlash("镜像已创建", "success");
            }
            setFormOpen(false);
            setEditing(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "保存镜像失败");
        } finally {
            setPending(false);
        }
    }

    async function toggleMirror(
        mirror: StorageMirrorDto,
        patch: { required?: boolean; enabled?: boolean },
    ) {
        const key = patch.required !== undefined
            ? `${mirror.id}:required`
            : `${mirror.id}:enabled`;
        if (pendingToggles[key]) {
            return;
        }
        const next = patch.required ?? patch.enabled ?? false;
        setToggleValues((current) => (
            { ...current, [key]: next }
        ));
        setPendingToggles((current) => (
            { ...current, [key]: true }
        ));
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/mirrors/${mirror.id}`,
                { method: "PATCH", body: JSON.stringify(patch) },
            );
            router.refresh();
        } catch (submitError) {
            setToggleValues((current) => {
                const nextValues = { ...current };
                delete nextValues[key];
                return nextValues;
            });
            showFlash(submitError instanceof Error
                ? submitError.message
                : "更新镜像失败", "danger");
        } finally {
            setPendingToggles((current) => {
                const nextPending = { ...current };
                delete nextPending[key];
                return nextPending;
            });
        }
    }

    async function deleteMirror() {
        if (!deleteTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/mirrors/${deleteTarget.id}`,
                { method: "DELETE" },
            );
            showFlash("镜像已删除", "success");
            setDeleteTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "删除镜像失败");
        } finally {
            setPending(false);
        }
    }

    const columns: Column<StorageMirrorDto>[] = [
        {
            id: "name",
            header: "名称",
            rowHeader: true,
            renderCell: (mirror) => mirror.name,
        },
        {
            id: "kind",
            header: "类型",
            renderCell: (mirror) => <code style={{ fontSize: 12 }}>{mirror.kind}</code>,
        },
        {
            id: "endpoint",
            header: "下载地址",
            renderCell: (mirror) => (
                <Text
                    size="small"
                    title={mirror.endpoint ?? undefined}
                    style={{
                        color: "var(--fgColor-muted)",
                        display: "block",
                        maxWidth: 220,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                    }}
                >
                    {mirror.endpoint ?? "—"}
                </Text>
            ),
        },
        {
            id: "publicBaseUrl",
            header: "公开地址",
            renderCell: (mirror) => (
                <span
                    style={{ display: "inline-flex", alignItems: "center", gap: 4, maxWidth: 280 }}>
          <Text
              size="small"
              title={mirror.publicBaseUrl}
              style={{
                  color: "var(--fgColor-muted)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
              }}
          >
            {mirror.publicBaseUrl}
          </Text>
          <IconButton
              aria-label="复制公开地址"
              title="复制公开地址"
              icon={CopyIcon}
              variant="invisible"
              onClick={async () => {
                  if (await copyText(mirror.publicBaseUrl)) {
                      showFlash("地址已复制", "success");
                  } else {
                      showFlash("复制失败，请允许剪贴板权限后重试", "danger");
                  }
              }}
          />
        </span>
            ),
        },
        {
            id: "groupName",
            header: "组",
            renderCell: (mirror) => <code style={{ fontSize: 12 }}>{mirror.groupName}</code>,
        },
        {
            id: "priority",
            header: "优先级",
            renderCell: (mirror) => mirror.priority,
        },
        {
            id: "required",
            header: "必填",
            renderCell: (mirror) => (
                <LabeledToggle
                    id={`mirror-required-${mirror.id}`}
                    label={`必填 ${mirror.name}`}
                    checked={toggleValues[`${mirror.id}:required`] ?? mirror.required}
                    disabled={!canManage}
                    pending={pendingToggles[`${mirror.id}:required`]}
                    onChange={(checked) => {
                        void toggleMirror(mirror, { required: checked });
                    }}
                />
            ),
        },
        {
            id: "enabled",
            header: "启用",
            renderCell: (mirror) => (
                <LabeledToggle
                    id={`mirror-enabled-${mirror.id}`}
                    label={`启用 ${mirror.name}`}
                    checked={toggleValues[`${mirror.id}:enabled`] ?? mirror.enabled}
                    disabled={!canManage}
                    pending={pendingToggles[`${mirror.id}:enabled`]}
                    onChange={(checked) => {
                        void toggleMirror(mirror, { enabled: checked });
                    }}
                />
            ),
        },
    ];

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (mirror) => (
                <span style={{ display: "inline-flex", gap: 4 }}>
          <IconButton
              aria-label="修改镜像"
              title="修改镜像"
              icon={PencilIcon}
              variant="invisible"
              onClick={() => openEdit(mirror)}
          />
          <IconButton
              aria-label="删除镜像"
              title="删除镜像"
              icon={TrashIcon}
              variant="invisible"
              onClick={() => {
                  setError(null);
                  setDeleteTarget(mirror);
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
                                <Button variant="primary" leadingVisual={PlusIcon} onClick={openCreate}>
                                    添加镜像
                                </Button>
                            )
                            : null
                    }
                />
                <AdminDataTable
                    ariaLabel="镜像列表"
                    data={mirrors}
                    columns={columns}
                    emptyTitle="还没有镜像"
                    emptyDescription="添加一个 S3、FTP 或 HTTP 镜像源。"
                />
            </div>

            {formOpen
                ? (
                    <FormDialog
                        title={editing
                            ? "修改镜像"
                            : "添加镜像"}
                        confirmLabel={editing
                            ? "保存"
                            : "添加"}
                        pending={pending}
                        confirmDisabled={
                            !form.name.trim() ||
                            !/^https:\/\//.test(form.publicBaseUrl.trim()) ||
                            !form.groupName.trim() ||
                            (
                                form.kind === "ftp" && !form.endpoint.trim()
                            )
                        }
                        width="xlarge"
                        onCancel={() => {
                            if (!pending) {
                                setFormOpen(false);
                                setEditing(null);
                                setForm(EMPTY_FORM);
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void submitForm();
                        }}
                    >
                        <div style={{ display: "grid", gap: 16 }}>
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="dialog-grid-2">
                                <FormControl disabled={pending}>
                                    <FormControl.Label>名称</FormControl.Label>
                                    <TextInput
                                        block
                                        value={form.name}
                                        onChange={(event) => setForm({
                                            ...form,
                                            name: event.target.value,
                                        })}
                                    />
                                </FormControl>
                                <FormControl disabled={pending || Boolean(editing)}>
                                    <FormControl.Label>类型</FormControl.Label>
                                    <Select
                                        block
                                        value={form.kind}
                                        onChange={(event) =>
                                            setForm({
                                                ...form,
                                                kind: event.target.value as MirrorKind,
                                            })
                                        }
                                    >
                                        <Select.Option value="s3">S3</Select.Option>
                                        <Select.Option value="ftp">FTP</Select.Option>
                                        <Select.Option value="http">HTTP</Select.Option>
                                    </Select>
                                </FormControl>
                            </div>
                            <FormControl>
                                <FormControl.Label>下载地址</FormControl.Label>
                                <TextInput
                                    block
                                    value={form.endpoint}
                                    placeholder="ftps://..."
                                    onChange={(event) => setForm({
                                        ...form,
                                        endpoint: event.target.value,
                                    })}
                                />
                                {form.kind === "ftp"
                                    ? (
                                        <FormControl.Caption>FTP 镜像只允许 ftps:// 或
                                            sftp://。</FormControl.Caption>
                                    )
                                    : null}
                            </FormControl>
                            <FormControl>
                                <FormControl.Label>公开地址</FormControl.Label>
                                <TextInput
                                    block
                                    value={form.publicBaseUrl}
                                    placeholder="https://..."
                                    onChange={(event) => setForm({
                                        ...form,
                                        publicBaseUrl: event.target.value,
                                    })}
                                />
                            </FormControl>
                            <div className="dialog-grid-2">
                                <FormControl disabled={pending}>
                                    <FormControl.Label>组</FormControl.Label>
                                    <TextInput
                                        block
                                        value={form.groupName}
                                        onChange={(event) => setForm({
                                            ...form,
                                            groupName: event.target.value,
                                        })}
                                    />
                                </FormControl>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>优先级</FormControl.Label>
                                    <TextInput
                                        block
                                        type="number"
                                        value={String(form.priority)}
                                        onChange={(event) =>
                                            setForm({
                                                ...form,
                                                priority: Number(event.target.value),
                                            })
                                        }
                                    />
                                </FormControl>
                            </div>
                            <LabeledCheckbox
                                checked={form.required}
                                onChange={(checked) => setForm({ ...form, required: checked })}
                                disabled={pending}
                            >
                                必填
                            </LabeledCheckbox>
                            <LabeledCheckbox
                                checked={form.enabled}
                                onChange={(checked) => setForm({ ...form, enabled: checked })}
                                disabled={pending}
                            >
                                启用
                            </LabeledCheckbox>
                        </div>
                    </FormDialog>
                )
                : null}

            {deleteTarget
                ? (
                    <ConfirmDialog
                        title="删除镜像"
                        confirmLabel="删除"
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setDeleteTarget(null);
                            }
                        }}
                        onConfirm={() => {
                            void deleteMirror();
                        }}
                    >
                        {error
                            ? <Banner variant="critical" title={error}/>
                            : null}
                        <Text>删除镜像 {deleteTarget.name}？</Text>
                    </ConfirmDialog>
                )
                : null}
        </>
    );
}
