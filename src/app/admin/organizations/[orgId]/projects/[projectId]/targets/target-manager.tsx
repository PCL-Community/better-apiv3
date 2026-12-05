"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { LabeledCheckbox } from "@/components/admin/labeled-checkbox";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { archValues, platformValues } from "@/infrastructure/db/schema/enums";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { TargetDto } from "@/modules/projects/schemas";
import { PencilIcon, PlusIcon, TrashIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    IconButton,
    Label,
    Select,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

const PLATFORM_LABELS: Record<string, string> = {
    windows: "Windows",
    linux: "Linux",
    macos: "macOS",
};

const ARCH_LABELS: Record<string, string> = {
    x64: "x64",
    arm64: "ARM64",
    universal: "Universal",
};

export function TargetManager(
    {
        organizationId,
        projectId,
        targets,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        targets: TargetDto[];
        canManage: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [platform, setPlatform] = useState<string>("windows");
    const [arch, setArch] = useState<string>("x64");
    const [packageName, setPackageName] = useState("portable");
    const [patchSupported, setPatchSupported] = useState(true);
    const [label, setLabel] = useState("");
    const [editTarget, setEditTarget] = useState<TargetDto | null>(null);
    const [editLabel, setEditLabel] = useState("");
    const [deleteTarget, setDeleteTarget] = useState<TargetDto | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function createTarget() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/targets`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        platform,
                        arch,
                        packageFormat: packageName.trim(),
                        delivery: ["deb", "rpm"].includes(packageName.trim())
                            ? "package_repo"
                            : "direct",
                        patchSupported,
                        ...(
                            label.trim()
                                ? { label: label.trim() }
                                : {}
                        ),
                    }),
                },
            );
            showFlash("目标已添加", "success");
            setCreateOpen(false);
            setLabel("");
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "添加目标失败");
        } finally {
            setPending(false);
        }
    }

    async function updateTarget() {
        if (!editTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/targets/${editTarget.id}`,
                { method: "PATCH", body: JSON.stringify({ label: editLabel.trim() || null }) },
            );
            showFlash("目标已更新", "success");
            setEditTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "更新目标失败");
        } finally {
            setPending(false);
        }
    }

    async function removeTarget() {
        if (!deleteTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/targets/${deleteTarget.id}`,
                { method: "DELETE" },
            );
            showFlash("目标已删除", "success");
            setDeleteTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "删除目标失败");
        } finally {
            setPending(false);
        }
    }

    const columns: Column<TargetDto>[] = [
        {
            id: "platform",
            header: "平台",
            rowHeader: true,
            renderCell: (target) => PLATFORM_LABELS[target.platform] ?? target.platform,
        },
        {
            id: "arch",
            header: "架构",
            renderCell: (target) => ARCH_LABELS[target.arch] ?? target.arch,
        },
        {
            id: "packageFormat",
            header: "安装包",
            renderCell: (target) => <code style={{ fontSize: 12 }}>{target.packageFormat}</code>,
        },
        {
            id: "delivery",
            header: "分发",
            renderCell: (target) =>
                target.delivery === "package_repo"
                    ? (
                        <Label variant="secondary">包仓库</Label>
                    )
                    : (
                        <Label variant="accent">直接下载</Label>
                    ),
        },
        {
            id: "label",
            header: "显示名",
            renderCell: (target) => target.label ?? "—",
        },
        {
            id: "createdAt",
            header: "创建时间",
            renderCell: (target) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(target.createdAt)}
                </Text>
            ),
        },
    ];

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (target) => (
                <span style={{ display: "inline-flex", gap: 4 }}>
          <IconButton
              aria-label="修改目标"
              title="修改目标"
              icon={PencilIcon}
              variant="invisible"
              onClick={() => {
                  setEditTarget(target);
                  setEditLabel(target.label ?? "");
                  setError(null);
              }}
          />
          <IconButton
              aria-label="删除目标"
              title="删除目标"
              icon={TrashIcon}
              variant="invisible"
              onClick={() => {
                  setDeleteTarget(target);
                  setError(null);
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
                                    添加目标
                                </Button>
                            )
                            : null
                    }
                />
                <AdminDataTable
                    ariaLabel="目标列表"
                    data={targets}
                    columns={columns}
                    emptyTitle="还没有目标"
                    emptyDescription="先添加一个平台、架构和安装包组合。"
                />
            </div>

            {createOpen
                ? (
                    <FormDialog
                        title="添加目标"
                        confirmLabel="添加目标"
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setCreateOpen(false);
                                setPlatform("windows");
                                setArch("x64");
                                setPackageName("portable");
                                setLabel("");
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void createTarget();
                        }}
                    >
                        <div style={{ display: "grid", gap: 16 }}>
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="dialog-grid-2">
                                <FormControl disabled={pending}>
                                    <FormControl.Label>平台</FormControl.Label>
                                    <Select
                                        block
                                        value={platform}
                                        onChange={(event) => setPlatform(event.target.value)}
                                    >
                                        {platformValues.map((value) => (
                                            <Select.Option key={value} value={value}>
                                                {PLATFORM_LABELS[value]}
                                            </Select.Option>
                                        ))}
                                    </Select>
                                </FormControl>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>架构</FormControl.Label>
                                    <Select
                                        block
                                        value={arch}
                                        onChange={(event) => setArch(event.target.value)}
                                    >
                                        {archValues.map((value) => (
                                            <Select.Option key={value} value={value}>
                                                {ARCH_LABELS[value]}
                                            </Select.Option>
                                        ))}
                                    </Select>
                                </FormControl>
                            </div>
                            <FormControl>
                                <FormControl.Label>安装包</FormControl.Label>
                                <TextInput
                                    block
                                    value={packageName}
                                    onChange={(event) => setPackageName(event.target.value.toLowerCase())}
                                    placeholder="portable"
                                />
                                <FormControl.Caption>
                                    例如 portable、deb、rpm、macos-app。
                                </FormControl.Caption>
                            </FormControl>
                            <LabeledCheckbox
                                checked={patchSupported}
                                onChange={setPatchSupported}
                                disabled={pending}
                            >
                                支持差分补丁
                            </LabeledCheckbox>
                            <FormControl>
                                <FormControl.Label>显示名</FormControl.Label>
                                <TextInput
                                    block
                                    value={label}
                                    onChange={(event) => setLabel(event.target.value)}
                                    placeholder="Windows x64 便携版"
                                />
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {editTarget
                ? (
                    <FormDialog
                        title="修改目标"
                        confirmLabel="保存"
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setEditTarget(null);
                                setEditLabel("");
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void updateTarget();
                        }}
                    >
                        <div style={{ display: "grid", gap: 16 }}>
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <FormControl disabled={pending}>
                                <FormControl.Label>显示名</FormControl.Label>
                                <TextInput
                                    block
                                    value={editLabel}
                                    onChange={(event) => setEditLabel(event.target.value)}
                                />
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {deleteTarget
                ? (
                    <ConfirmDialog
                        title="删除目标"
                        confirmLabel="删除"
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setDeleteTarget(null);
                            }
                        }}
                        onConfirm={() => {
                            void removeTarget();
                        }}
                    >
                        {error
                            ? <Banner variant="critical" title={error}/>
                            : null}
                        <Text>
                            删除 {deleteTarget.platform}/{deleteTarget.arch}/{deleteTarget.packageFormat}？已有产物
                            引用该目标后不能删除。
                        </Text>
                    </ConfirmDialog>
                )
                : null}
        </>
    );
}
