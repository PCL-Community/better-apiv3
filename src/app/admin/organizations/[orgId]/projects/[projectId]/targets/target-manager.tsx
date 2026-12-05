"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { DialogOptionRow } from "@/components/admin/dialog-option-row";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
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
    SegmentedControl,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

const PLATFORM_LABELS: Record<TargetDto["platform"], string> = {
    windows: "Windows",
    linux: "Linux",
    macos: "macOS",
};

const ARCH_LABELS: Record<TargetDto["arch"], string> = {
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
                        subtitle="定义客户端的操作系统、CPU 架构与分发包形态。"
                        confirmLabel="添加目标"
                        width="xlarge"
                        pending={pending}
                        confirmDisabled={!packageName.trim()}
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
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}

                            <div className="gh-dialog-section">
                                <span className="gh-dialog-section-title">平台与架构</span>
                                <div className="dialog-grid-2">
                                    <FormControl disabled={pending}>
                                        <FormControl.Label>操作系统</FormControl.Label>
                                        <SegmentedControl aria-label="操作系统" fullWidth>
                                            {platformValues.map((value) => (
                                                <SegmentedControl.Button
                                                    key={value}
                                                    selected={platform === value}
                                                    disabled={pending}
                                                    onClick={() => setPlatform(value)}
                                                >
                                                    {PLATFORM_LABELS[value]}
                                                </SegmentedControl.Button>
                                            ))}
                                        </SegmentedControl>
                                    </FormControl>
                                    <FormControl disabled={pending}>
                                        <FormControl.Label>CPU 架构</FormControl.Label>
                                        <SegmentedControl aria-label="CPU 架构" fullWidth>
                                            {archValues.map((value) => (
                                                <SegmentedControl.Button
                                                    key={value}
                                                    selected={arch === value}
                                                    disabled={pending}
                                                    onClick={() => setArch(value)}
                                                >
                                                    {ARCH_LABELS[value]}
                                                </SegmentedControl.Button>
                                            ))}
                                        </SegmentedControl>
                                    </FormControl>
                                </div>
                            </div>

                            <div className="gh-dialog-section">
                                <span className="gh-dialog-section-title">包形态与展示</span>
                                <div className="dialog-grid-2">
                                    <FormControl disabled={pending} required>
                                        <FormControl.Label>安装包</FormControl.Label>
                                        <TextInput
                                            block
                                            value={packageName}
                                            onChange={(event) => setPackageName(event.target.value.toLowerCase())}
                                            placeholder="portable"
                                        />
                                        <FormControl.Caption>
                                            作为查询参数 package_format，创建后不可修改。
                                        </FormControl.Caption>
                                    </FormControl>
                                    <FormControl disabled={pending}>
                                        <FormControl.Label>显示名称（可选）</FormControl.Label>
                                        <TextInput
                                            block
                                            value={label}
                                            onChange={(event) => setLabel(event.target.value)}
                                            placeholder="Windows x64 便携版"
                                        />
                                        <FormControl.Caption>
                                            用于在管理后台中快速辨识此目标。
                                        </FormControl.Caption>
                                    </FormControl>
                                </div>
                                <div className="gh-dialog-preset-row">
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        常用包形态：
                                    </Text>
                                    {[
                                        "portable",
                                        "installer",
                                        "deb",
                                        "rpm",
                                        "appimage",
                                        "macos-app",
                                    ].map((preset) => (
                                        <button
                                            key={preset}
                                            type="button"
                                            className="gh-dialog-preset-chip"
                                            data-active={packageName === preset
                                                ? "true"
                                                : undefined}
                                            disabled={pending}
                                            onClick={() => setPackageName(preset)}
                                        >
                                            {preset}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="gh-dialog-option-list">
                                <DialogOptionRow
                                    title="支持差分补丁"
                                    description="允许为该目标上传并验证 bsdiff 增量更新补丁，降低客户端升级流量。"
                                    checked={patchSupported}
                                    disabled={pending}
                                    onChange={setPatchSupported}
                                />
                            </div>

                            <div className="gh-dialog-summary">
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">目标组合标识</span>
                                    <span className="gh-dialog-kv-value">
                                        <code className="gh-code">
                                            {platform} / {arch} / {packageName.trim() || "—"}
                                        </code>
                                    </span>
                                </div>
                            </div>
                        </div>
                    </FormDialog>
                )
                : null}

            {editTarget
                ? (
                    <FormDialog
                        title="修改目标"
                        subtitle="仅支持更新目标的显示名称，平台、架构与包形态不可变更。"
                        confirmLabel="保存修改"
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
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="gh-dialog-summary">
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">目标组合</span>
                                    <span className="gh-dialog-kv-value">
                                        <code className="gh-code">
                                            {editTarget.platform} / {editTarget.arch} / {editTarget.packageFormat}
                                        </code>
                                    </span>
                                </div>
                            </div>
                            <FormControl disabled={pending}>
                                <FormControl.Label>显示名称</FormControl.Label>
                                <TextInput
                                    block
                                    value={editLabel}
                                    placeholder="例如 Windows x64 便携版"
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
                        confirmLabel="删除目标"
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
                            确认删除此分发目标？若已有版本产物引用该目标，则无法删除。
                        </Text>
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">目标组合</span>
                                <span className="gh-dialog-kv-value">
                                    <code className="gh-code">
                                        {deleteTarget.platform} / {deleteTarget.arch} / {deleteTarget.packageFormat}
                                    </code>
                                </span>
                            </div>
                            {deleteTarget.label
                                ? (
                                    <div className="gh-dialog-kv">
                                        <span className="gh-dialog-kv-label">显示名称</span>
                                        <span
                                            className="gh-dialog-kv-value">{deleteTarget.label}</span>
                                    </div>
                                )
                                : null}
                        </div>
                    </ConfirmDialog>
                )
                : null}
        </>
    );
}
