"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { ReleaseDto } from "@/modules/releases/schemas";
import { PlusIcon, SearchIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    Label,
    Link,
    SegmentedControl,
    Text,
    Textarea,
    TextInput,
} from "@primer/react";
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
    const [stateFilter, setStateFilter] = useState<"all" | "draft" | "processing" | "ready" | "failed">(
        "all");
    const [query, setQuery] = useState("");

    const filteredReleases = releases.filter((release) => {
        if (stateFilter !== "all" && release.state !== stateFilter) {
            return false;
        }
        const trimmed = query.trim().toLowerCase();
        if (!trimmed) {
            return true;
        }
        return (
            release.version.toLowerCase().includes(trimmed) ||
            String(release.versionCode).includes(trimmed)
        );
    });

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
            renderCell: (release) => <code className="gh-code">{release.versionCode}</code>,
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
                filters={
                    <>
                        <SegmentedControl
                            aria-label="版本状态筛选"
                            onChange={(index) => {
                                const states = [
                                    "all",
                                    "draft",
                                    "processing",
                                    "ready",
                                    "failed",
                                ] as const;
                                const next = states[index];
                                if (next) {
                                    setStateFilter(next);
                                }
                            }}
                        >
                            <SegmentedControl.Button selected={stateFilter === "all"}>
                                全部
                            </SegmentedControl.Button>
                            <SegmentedControl.Button selected={stateFilter === "draft"}>
                                草稿
                            </SegmentedControl.Button>
                            <SegmentedControl.Button selected={stateFilter === "processing"}>
                                处理中
                            </SegmentedControl.Button>
                            <SegmentedControl.Button selected={stateFilter === "ready"}>
                                已就绪
                            </SegmentedControl.Button>
                            <SegmentedControl.Button selected={stateFilter === "failed"}>
                                失败
                            </SegmentedControl.Button>
                        </SegmentedControl>
                        <div style={{ flex: 1, minWidth: 220 }}>
                            <TextInput
                                block
                                leadingVisual={SearchIcon}
                                placeholder="搜索版本号或版本代码"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                            />
                        </div>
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
                                新建版本
                            </Button>
                        )
                        : null
                }
            />
            <AdminDataTable
                ariaLabel="版本列表"
                data={filteredReleases}
                columns={columns}
                emptyTitle={releases.length === 0
                    ? "还没有版本"
                    : "没有匹配的版本"}
                emptyDescription={
                    releases.length === 0
                        ? "创建一个版本草稿，再上传各目标产物与差分补丁。"
                        : "请调整状态筛选条件或清空搜索关键词。"
                }
            />
            {createOpen
                ? (
                    <FormDialog
                        title="新建版本"
                        subtitle="创建版本草稿后，可继续上传各目标产物、差分补丁并准备发布。"
                        confirmLabel="创建版本"
                        width="xlarge"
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
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="dialog-grid-2">
                                <FormControl disabled={pending}>
                                    <FormControl.Label>版本号</FormControl.Label>
                                    <TextInput
                                        block
                                        value={version}
                                        placeholder="1.8.0"
                                        onChange={(event) => setVersion(event.target.value)}
                                    />
                                    <FormControl.Caption>
                                        展示给用户的版本标识，如 <code
                                        className="gh-code">1.8.0</code> 或 <code
                                        className="gh-code">2.0.0-beta.1</code>。
                                    </FormControl.Caption>
                                </FormControl>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>版本代码</FormControl.Label>
                                    <TextInput
                                        block
                                        inputMode="numeric"
                                        value={versionCode}
                                        placeholder="524"
                                        onChange={(event) => setVersionCode(event.target.value)}
                                    />
                                    <FormControl.Caption>
                                        单调递增的正整数，客户端据此判断是否存在更高版本。
                                    </FormControl.Caption>
                                </FormControl>
                            </div>
                            <FormControl disabled={pending}>
                                <FormControl.Label>版本说明（可选）</FormControl.Label>
                                <Textarea
                                    block
                                    value={notes}
                                    rows={5}
                                    resize="vertical"
                                    placeholder="支持 Markdown 格式，例如本次更新的新增功能、改动与修复说明…"
                                    onChange={(event) => setNotes(event.target.value)}
                                />
                                <FormControl.Caption>
                                    将随更新清单下发，可在版本详情页中继续编辑。
                                </FormControl.Caption>
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}
        </div>
    );
}
