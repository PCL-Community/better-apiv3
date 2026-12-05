"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { ReleaseDto } from "@/modules/releases/schemas";
import { PlusIcon } from "@primer/octicons-react";
import { Banner, Button, FormControl, Label, Link, Text, Textarea, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

const STATE_LABELS: Record<string, string> = {
    draft: "草稿",
    processing: "处理中",
    ready: "已就绪",
    failed: "失败",
};

export function ReleaseManager(
    {
        organizationId,
        projectId,
        releases,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        releases: ReleaseDto[];
        canManage: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [version, setVersion] = useState("");
    const [versionCode, setVersionCode] = useState("");
    const [notes, setNotes] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function createRelease() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const release = await apiFetch<ReleaseDto>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/releases`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        version: version.trim(),
                        versionCode: Number(versionCode),
                        notes,
                    }),
                },
            );
            showFlash("版本已创建", "success");
            setCreateOpen(false);
            setVersion("");
            setVersionCode("");
            setNotes("");
            router.push(
                `/admin/organizations/${organizationId}/projects/${projectId}/releases/${release.id}`,
            );
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "创建版本失败");
        } finally {
            setPending(false);
        }
    }

    const columns: Column<ReleaseDto>[] = [
        {
            id: "version",
            header: "版本",
            rowHeader: true,
            renderCell: (release) => (
                <Link
                    href={`/admin/organizations/${organizationId}/projects/${projectId}/releases/${release.id}`}
                >
                    {release.version}
                </Link>
            ),
        },
        {
            id: "versionCode",
            header: "版本代码",
            renderCell: (release) => <code style={{ fontSize: 12 }}>{release.versionCode}</code>,
        },
        {
            id: "state",
            header: "状态",
            renderCell: (release) => (
                <Label
                    variant={
                        release.state === "ready"
                            ? "success"
                            : release.state === "failed"
                                ? "danger"
                                : release.state === "processing"
                                    ? "attention"
                                    : "secondary"
                    }
                >
                    {STATE_LABELS[release.state] ?? release.state}
                </Label>
            ),
        },
        {
            id: "artifacts",
            header: "产物",
            renderCell: (release) => (
                <span>
                    {release.verifiedArtifactCount} / {release.artifactCount}
                </span>
            ),
        },
        {
            id: "updatedAt",
            header: "更新时间",
            renderCell: (release) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(release.updatedAt)}
                </Text>
            ),
        },
    ];

    return (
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
                                新建版本
                            </Button>
                        )
                        : null
                }
            />
            <AdminDataTable
                ariaLabel="版本列表"
                data={releases}
                columns={columns}
                emptyTitle="还没有版本"
                emptyDescription="创建一个版本，再上传各目标的产物。"
            />
            {createOpen
                ? (
                    <FormDialog
                        title="新建版本"
                        confirmLabel="创建版本"
                        pending={pending}
                        confirmDisabled={
                            !version.trim() ||
                            !Number.isInteger(Number(versionCode)) ||
                            Number(versionCode) <= 0
                        }
                        onCancel={() => {
                            if (!pending) {
                                setCreateOpen(false);
                                setVersion("");
                                setVersionCode("");
                                setNotes("");
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void createRelease();
                        }}
                    >
                        <div style={{ display: "grid", gap: 16 }}>
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <FormControl>
                                <FormControl.Label>版本号</FormControl.Label>
                                <TextInput
                                    block
                                    value={version}
                                    placeholder="1.8.0"
                                    onChange={(event) => setVersion(event.target.value)}
                                />
                            </FormControl>
                            <FormControl>
                                <FormControl.Label>版本代码</FormControl.Label>
                                <TextInput
                                    block
                                    inputMode="numeric"
                                    value={versionCode}
                                    placeholder="524"
                                    onChange={(event) => setVersionCode(event.target.value)}
                                />
                            </FormControl>
                            <FormControl>
                                <FormControl.Label>版本说明</FormControl.Label>
                                <Textarea
                                    block
                                    value={notes}
                                    rows={6}
                                    onChange={(event) => setNotes(event.target.value)}
                                />
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}
        </div>
    );
}
