"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto, TargetDto } from "@/modules/projects/schemas";
import type { ReleaseDetailDto } from "@/modules/releases/schemas";
import type { VerifiedArtifactCandidate } from "@/modules/releases/service";
import { PlusIcon } from "@primer/octicons-react";
import { Banner, Button, Label, Text } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { MirrorStateDialog } from "./mirror-state-dialog";
import { PublishingPanel } from "./publishing-panel";
import { ReleaseNotesEditor } from "./release-notes-editor";
import { UploadArtifactDialog } from "./upload-artifact-dialog";
import { UploadPatchDialog } from "./upload-patch-dialog";

type Artifact = ReleaseDetailDto["artifacts"][number];

const STATE_LABELS: Record<string, string> = {
    pending_upload: "等待上传",
    verifying: "校验中",
    verified: "已验证",
    rejected: "已拒绝",
};

function formatBytes(value: number): string {
    if (value >= 1024 * 1024 * 1024) {
        return `${(
            value / 1024 / 1024 / 1024
        ).toFixed(2)} GiB`;
    }
    if (value >= 1024 * 1024) {
        return `${(
            value / 1024 / 1024
        ).toFixed(1)} MiB`;
    }
    return `${Math.ceil(value / 1024)} KiB`;
}

export function ReleaseDetailView(
    {
        organizationId,
        projectId,
        release,
        targets,
        channels,
        supportedLocales,
        baseArtifacts,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        release: ReleaseDetailDto;
        targets: TargetDto[];
        channels: ChannelDto[];
        supportedLocales: string[];
        baseArtifacts: VerifiedArtifactCandidate[];
        canManage: boolean;
    },
) {
    const router = useRouter();
    const [uploadOpen, setUploadOpen] = useState(false);
    const [patchOpen, setPatchOpen] = useState(false);
    const [mirrorArtifact, setMirrorArtifact] = useState<Artifact | null>(null);
    const [error, setError] = useState<string | null>(null);
    const canUploadPatch = release.artifacts.some(
        (artifact) =>
            artifact.state === "verified" &&
            baseArtifacts.some(
                (base) =>
            base.targetId === artifact.targetId && base.id !== artifact.id,
            ),
    );

    const columns: Column<Artifact>[] = [
        {
            id: "target",
            header: "目标",
            rowHeader: true,
            renderCell: (artifact) =>
                `${artifact.target.platform} / ${artifact.target.arch} / ${artifact.target.packageFormat}`,
        },
        {
            id: "fileName",
            header: "文件",
            renderCell: (artifact) => (
                <span title={artifact.fileName}>
                    {artifact.fileName.length > 36
                        ? `${artifact.fileName.slice(0, 33)}...`
                        : artifact.fileName}
                </span>
            ),
        },
        {
            id: "size",
            header: "大小",
            renderCell: (artifact) => formatBytes(artifact.size),
        },
        {
            id: "state",
            header: "状态",
            renderCell: (artifact) => (
                <Label
                    variant={
                        artifact.state === "verified"
                            ? "success"
                            : artifact.state === "rejected"
                                ? "danger"
                                : artifact.state === "verifying"
                                    ? "attention"
                                    : "secondary"
                    }
                >
                    {STATE_LABELS[artifact.state] ?? artifact.state}
                </Label>
            ),
        },
        {
            id: "error",
            header: "错误",
            renderCell: (artifact) =>
                artifact.errorCode
                    ? (
                        <Text size="small" style={{ color: "var(--fgColor-danger)" }}>
                            {artifact.errorCode}
                        </Text>
                    )
                    : (
                        "—"
                    ),
        },
        {
            id: "verifiedAt",
            header: "验证时间",
            renderCell: (artifact) =>
                artifact.verifiedAt
                    ? formatDateTime(artifact.verifiedAt)
                    : "—",
        },
    ];

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (artifact) =>
                artifact.state === "verified"
                    ? (
                        <Button
                            size="small"
                            variant="invisible"
                            onClick={() => setMirrorArtifact(artifact)}
                        >
                            镜像
                        </Button>
                    )
                    : artifact.state === "pending_upload" || artifact.state === "rejected"
                        ? (
                            <Button size="small" variant="invisible"
                                    onClick={() => setUploadOpen(true)}>
                                上传
                            </Button>
                        )
                        : null,
        });
    }

    return (
        <div style={{ display: "grid", gap: 16 }}>
            {error
                ? <Banner variant="critical" title={error}/>
                : null}
            <div
                style={{
                    border: "1px solid var(--borderColor-default)",
                    borderRadius: "var(--borderRadius-medium)",
                    display: "grid",
                    gap: 8,
                    padding: 16,
                }}
            >
                <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
                    <Text weight="semibold">{release.version}</Text>
                    <Label variant={release.state === "draft"
                        ? "secondary"
                        : "success"}>
                        {release.state === "draft"
                            ? "草稿"
                            : release.state}
                    </Label>
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        版本代码 {release.versionCode}
                    </Text>
                </div>
                {release.notes
                    ? <Text size="small">{release.notes}</Text>
                    : null}
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    产物 {release.verifiedArtifactCount} / {release.artifactCount} 已验证
                </Text>
            </div>

            <ListToolbar
                action={
                    canManage
                        ? (
                            <div style={{ display: "inline-flex", gap: 8 }}>
                                <Button
                                    variant="default"
                                    onClick={() => {
                                        setError(null);
                                        setPatchOpen(true);
                                    }}
                                    disabled={!canUploadPatch}
                                >
                                    上传补丁
                                </Button>
                                <Button
                                    variant="primary"
                                    leadingVisual={PlusIcon}
                                    onClick={() => {
                                        setError(null);
                                        setUploadOpen(true);
                                    }}
                                >
                                    上传产物
                                </Button>
                            </div>
                        )
                        : null
                }
            />
            <AdminDataTable
                ariaLabel="产物列表"
                data={release.artifacts}
                columns={columns}
                emptyTitle="还没有产物"
                emptyDescription="上传第一个目标产物后，服务端会开始校验。"
            />

            <PublishingPanel
                organizationId={organizationId}
                projectId={projectId}
                releaseId={release.id}
                releaseState={release.state}
                channels={channels}
                targets={targets}
                missingTargets={targets.filter(
                    (target) =>
                        target.delivery === "direct" &&
                        !release.artifacts.some(
                            (artifact) =>
                        artifact.targetId === target.id && artifact.state === "verified",
                        ),
                )}
                canManage={canManage}
            />

            <ReleaseNotesEditor
                organizationId={organizationId}
                projectId={projectId}
                releaseId={release.id}
                supportedLocales={supportedLocales}
                canManage={canManage}
            />

            {release.patches.length > 0
                ? (
                    <div style={{ display: "grid", gap: 8 }}>
                        <Text weight="semibold">差分补丁</Text>
                        {release.patches.map((patch) => (
                            <div
                                key={patch.id}
                                style={{
                                    border: "1px solid var(--borderColor-default)",
                                    borderRadius: "var(--borderRadius-medium)",
                                    display: "flex",
                                    flexWrap: "wrap",
                                    gap: 8,
                                    justifyContent: "space-between",
                                    padding: 12,
                                }}
                            >
                                <code style={{ fontSize: 12 }}>{patch.fileName}</code>
                                <Label
                                    variant={
                                        patch.state === "verified"
                                            ? "success"
                                            : patch.state === "rejected"
                                                ? "danger"
                                                : "attention"
                                    }
                                >
                                    {STATE_LABELS[patch.state] ?? patch.state}
                                </Label>
                            </div>
                        ))}
                    </div>
                )
                : null}

            {mirrorArtifact
                ? (
                    <MirrorStateDialog
                        organizationId={organizationId}
                        projectId={projectId}
                        releaseId={release.id}
                        artifactId={mirrorArtifact.id}
                        onClose={() => setMirrorArtifact(null)}
                    />
                )
                : null}

            {uploadOpen
                ? (
                    <UploadArtifactDialog
                        organizationId={organizationId}
                        projectId={projectId}
                        release={release}
                        targets={targets}
                        onClose={() => {
                            setUploadOpen(false);
                            router.refresh();
                        }}
                    />
                )
                : null}

            {patchOpen
                ? (
                    <UploadPatchDialog
                        organizationId={organizationId}
                        projectId={projectId}
                        release={release}
                        baseArtifacts={baseArtifacts}
                        onClose={() => {
                            setPatchOpen(false);
                            router.refresh();
                        }}
                    />
                )
                : null}
        </div>
    );
}
