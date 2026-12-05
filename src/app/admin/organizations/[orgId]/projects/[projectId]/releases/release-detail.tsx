"use client";

import { EmptyState } from "@/components/admin/empty-state";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto, TargetDto } from "@/modules/projects/schemas";
import type { ReleaseDetailDto } from "@/modules/releases/schemas";
import type { VerifiedArtifactCandidate } from "@/modules/releases/service";
import {
    CheckCircleIcon,
    CopyIcon,
    CpuIcon,
    DiffIcon,
    DotFillIcon,
    PackageIcon,
    PencilIcon,
    ServerIcon,
    TagIcon,
    UploadIcon,
    XCircleIcon,
} from "@primer/octicons-react";
import {
    Banner,
    Button,
    CounterLabel,
    FormControl,
    IconButton,
    Label,
    Text,
    Textarea,
    TextInput,
} from "@primer/react";
import { useRouter } from "next/navigation";
import React, { useCallback, useState } from "react";

import { MirrorStateDialog } from "./mirror-state-dialog";
import { PublishingPanel, type PublishingSummary } from "./publishing-panel";
import { type ReleaseNotesCoverage, ReleaseNotesEditor } from "./release-notes-editor";
import { UploadArtifactDialog } from "./upload-artifact-dialog";
import { UploadPatchDialog } from "./upload-patch-dialog";

type Artifact = ReleaseDetailDto["artifacts"][number];

const ARTIFACT_STATE_LABELS: Record<string, string> = {
    pending_upload: "等待上传",
    verifying: "校验中",
    verified: "已验证",
    rejected: "已拒绝",
};

const RELEASE_STATE_LABELS: Record<string, string> = {
    draft: "草稿",
    processing: "处理中",
    ready: "已就绪",
    failed: "失败",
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

function releaseStateVariant(state: string): "success" | "danger" | "attention" | "secondary" {
    if (state === "ready") {
        return "success";
    }
    if (state === "failed") {
        return "danger";
    }
    if (state === "processing") {
        return "attention";
    }
    return "secondary";
}

function artifactStateVariant(state: string): "success" | "danger" | "attention" | "secondary" {
    if (state === "verified") {
        return "success";
    }
    if (state === "rejected") {
        return "danger";
    }
    if (state === "verifying") {
        return "attention";
    }
    return "secondary";
}

function ChecklistStep(
    {
        status,
        children,
    }: {
        status: "done" | "blocker" | "pending";
        children: React.ReactNode;
    },
) {
    const dataOk = status === "done"
        ? "true"
        : status === "blocker"
            ? "false"
            : "pending";
    return (
        <span className="gh-checklist-item" data-ok={dataOk}>
            {status === "done"
                ? <CheckCircleIcon size={15}/>
                : status === "blocker"
                    ? <XCircleIcon size={15}/>
                    : <DotFillIcon size={15}/>}
            <span>{children}</span>
        </span>
    );
}

export function ReleaseDetailView(
    {
        organizationId,
        projectId,
        release,
        targets,
        channels,
        defaultLocale,
        supportedLocales,
        baseArtifacts,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        release: ReleaseDetailDto;
        targets: TargetDto[];
        channels: ChannelDto[];
        defaultLocale: string;
        supportedLocales: string[];
        baseArtifacts: VerifiedArtifactCandidate[];
        canManage: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [uploadTargetId, setUploadTargetId] = useState<string | undefined>(undefined);
    const [uploadOpen, setUploadOpen] = useState(false);
    const [patchOpen, setPatchOpen] = useState(false);
    const [editOpen, setEditOpen] = useState(false);
    const [mirrorArtifact, setMirrorArtifact] = useState<Artifact | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [notesCoverage, setNotesCoverage] = useState<ReleaseNotesCoverage>({
        loaded: false,
        filledCount: 0,
        totalCount: supportedLocales.length,
        defaultFilled: false,
    });
    const [publishingSummary, setPublishingSummary] = useState<PublishingSummary>({
        loaded: false,
        preparationCount: 0,
        hasReadyOrDeployed: false,
        deployedCount: 0,
        awaitingSignatureCount: 0,
    });

    const handleNotesCoverageChange = useCallback((coverage: ReleaseNotesCoverage) => {
        setNotesCoverage(coverage);
    }, []);

    const handlePublishingSummaryChange = useCallback((summary: PublishingSummary) => {
        setPublishingSummary(summary);
    }, []);

    const directTargets = targets.filter((target) => target.delivery === "direct");
    const missingTargets = directTargets.filter(
        (target) =>
            !release.artifacts.some(
                (artifact) => artifact.targetId === target.id && artifact.state === "verified",
            ),
    );
    const verifiedDirectCount = directTargets.length - missingTargets.length;
    const allDirectVerified = directTargets.length > 0 && missingTargets.length === 0;

    const canUploadPatch = release.artifacts.some(
        (artifact) =>
            artifact.state === "verified" &&
            baseArtifacts.some(
                (base) => base.targetId === artifact.targetId && base.id !== artifact.id,
            ),
    );

    const canEditDraft = canManage && release.state === "draft";

    function openUpload(targetId?: string) {
        setError(null);
        setUploadTargetId(targetId);
        setUploadOpen(true);
    }

    return (
        <div style={{ display: "grid", gap: 16 }}>
            <div className="gh-editor-bar">
                <div className="gh-editor-bar-meta">
                    <TagIcon size={16}/>
                    <Text weight="semibold">{release.version}</Text>
                    <Label variant={releaseStateVariant(release.state)}>
                        {RELEASE_STATE_LABELS[release.state] ?? release.state}
                    </Label>
                    <code className="gh-code">#{release.versionCode}</code>
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        更新于 {formatDateTime(release.updatedAt)}
                    </Text>
                </div>
                <div className="gh-editor-bar-actions">
                    {canEditDraft
                        ? (
                            <Button
                                size="small"
                                variant="default"
                                leadingVisual={PencilIcon}
                                onClick={() => setEditOpen(true)}
                            >
                                编辑版本信息
                            </Button>
                        )
                        : null}
                </div>
            </div>

            {error
                ? <Banner variant="critical" title={error} onDismiss={() => setError(null)}/>
                : null}

            <div className="release-editor-grid">
                <div style={{ display: "grid", gap: 16, minWidth: 0 }}>
                    <section className="gh-box" id="release-assets">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <PackageIcon size={16}/>
                                <span>构建产物</span>
                                <CounterLabel>{release.artifacts.length}</CounterLabel>
                            </span>
                            {canManage
                                ? (
                                    <div style={{
                                        display: "inline-flex",
                                        flexWrap: "wrap",
                                        gap: 8,
                                    }}>
                                        <Button
                                            size="small"
                                            variant="default"
                                            leadingVisual={DiffIcon}
                                            title={canUploadPatch
                                                ? "上传基于历史版本产物的 bsdiff 差分补丁"
                                                : "需先有同目标的已验证当前产物与历史基础产物后才能上传补丁"}
                                            onClick={() => {
                                                setError(null);
                                                setPatchOpen(true);
                                            }}
                                            disabled={!canUploadPatch}
                                        >
                                            上传补丁
                                        </Button>
                                        <Button
                                            size="small"
                                            variant="primary"
                                            leadingVisual={UploadIcon}
                                            onClick={() => openUpload(undefined)}
                                        >
                                            上传产物
                                        </Button>
                                    </div>
                                )
                                : null}
                        </div>

                        {release.artifacts.length === 0
                            ? (
                                <div className="gh-box-body">
                                    <EmptyState
                                        variant="plain"
                                        icon={PackageIcon}
                                        title="还没有上传任何构建产物"
                                        description="点击右上角“上传产物”或在右侧构建目标列表中选择对应目标上传安装包；校验通过后即可准备发布。"
                                    />
                                </div>
                            )
                            : (
                                <div className="gh-table-wrap">
                                    <table className="gh-table" aria-label="产物列表">
                                        <thead>
                                        <tr>
                                            <th>构建目标</th>
                                            <th>文件与校验</th>
                                            <th>大小</th>
                                            <th>状态</th>
                                            {canManage
                                                ? <th style={{ textAlign: "right" }}>操作</th>
                                                : null}
                                        </tr>
                                        </thead>
                                        <tbody>
                                        {release.artifacts.map((artifact) => (
                                            <tr key={artifact.id}>
                                                <td>
                                                    <div style={{ display: "grid", gap: 2 }}>
                                                        <Text size="small" weight="semibold">
                                                            {artifact.target.platform} / {artifact.target.arch} / {artifact.target.packageFormat}
                                                        </Text>
                                                        <Text size="small" style={{
                                                            color: "var(--fgColor-muted)",
                                                            fontSize: 12,
                                                        }}>
                                                            {artifact.target.label}
                                                        </Text>
                                                    </div>
                                                </td>
                                                <td>
                                                    <div style={{
                                                        display: "grid",
                                                        gap: 3,
                                                        minWidth: 0,
                                                    }}>
                                                        <code className="gh-code"
                                                              title={artifact.fileName}>
                                                            {artifact.fileName.length > 36
                                                                ? `${artifact.fileName.slice(
                                                                    0,
                                                                    33,
                                                                )}…`
                                                                : artifact.fileName}
                                                        </code>
                                                        <span style={{
                                                            alignItems: "center",
                                                            display: "inline-flex",
                                                            gap: 4,
                                                        }}>
                                                                <Text
                                                                    size="small"
                                                                    style={{
                                                                        color: "var(--fgColor-muted)",
                                                                        fontFamily: "var(--fontStack-monospace)",
                                                                        fontSize: 11,
                                                                    }}
                                                                    title={artifact.sha256}
                                                                >
                                                                    SHA-256: {artifact.sha256.slice(
                                                                    0,
                                                                    12,
                                                                )}…
                                                                </Text>
                                                                <IconButton
                                                                    aria-label="复制产物 SHA-256"
                                                                    title="复制完整 SHA-256"
                                                                    icon={CopyIcon}
                                                                    size="small"
                                                                    variant="invisible"
                                                                    onClick={async () => {
                                                                        if (await copyText(artifact.sha256)) {
                                                                            showFlash(
                                                                                "产物 SHA-256 已复制",
                                                                                "success",
                                                                            );
                                                                        } else {
                                                                            showFlash(
                                                                                "复制失败，请允许剪贴板权限后重试",
                                                                                "danger",
                                                                            );
                                                                        }
                                                                    }}
                                                                />
                                                            </span>
                                                    </div>
                                                </td>
                                                <td style={{ whiteSpace: "nowrap" }}>
                                                    {formatBytes(artifact.size)}
                                                </td>
                                                <td>
                                                    <div style={{
                                                        display: "grid",
                                                        gap: 4,
                                                        justifyItems: "start",
                                                    }}>
                                                        <Label
                                                            variant={artifactStateVariant(artifact.state)}>
                                                            {ARTIFACT_STATE_LABELS[artifact.state]
                                                             ?? artifact.state}
                                                        </Label>
                                                        {artifact.errorCode
                                                            ? (
                                                                <Text size="small" style={{
                                                                    color: "var(--fgColor-danger)",
                                                                    fontSize: 11,
                                                                }}>
                                                                    {artifact.errorCode}
                                                                </Text>
                                                            )
                                                            : artifact.verifiedAt
                                                                ? (
                                                                    <Text size="small" style={{
                                                                        color: "var(--fgColor-muted)",
                                                                        fontSize: 11,
                                                                    }}>
                                                                        {formatDateTime(artifact.verifiedAt)}
                                                                    </Text>
                                                                )
                                                                : null}
                                                    </div>
                                                </td>
                                                {canManage
                                                    ? (
                                                        <td style={{
                                                            textAlign: "right",
                                                            whiteSpace: "nowrap",
                                                        }}>
                                                            {artifact.state === "verified"
                                                                ? (
                                                                    <Button
                                                                        size="small"
                                                                        variant="invisible"
                                                                        leadingVisual={ServerIcon}
                                                                        onClick={() => setMirrorArtifact(
                                                                            artifact)}
                                                                    >
                                                                        镜像状态
                                                                    </Button>
                                                                )
                                                                : artifact.state
                                                                  === "pending_upload"
                                                                  || artifact.state === "rejected"
                                                                    ? (
                                                                        <Button
                                                                            size="small"
                                                                            variant="invisible"
                                                                            leadingVisual={UploadIcon}
                                                                            onClick={() => openUpload(
                                                                                artifact.targetId)}
                                                                        >
                                                                            重新上传
                                                                        </Button>
                                                                    )
                                                                    : null}
                                                        </td>
                                                    )
                                                    : null}
                                            </tr>
                                        ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}

                        {release.patches.length > 0
                            ? (
                                <>
                                    <div className="gh-box-subheader">
                                        <span style={{
                                            alignItems: "center",
                                            display: "inline-flex",
                                            gap: 6,
                                        }}>
                                            <DiffIcon size={14}/>
                                            <span>差分补丁</span>
                                            <CounterLabel>{release.patches.length}</CounterLabel>
                                        </span>
                                        <Text size="small" style={{
                                            color: "var(--fgColor-muted)",
                                            fontWeight: 400,
                                        }}>
                                            bsdiff 增量更新包
                                        </Text>
                                    </div>
                                    <div className="gh-box-list">
                                        {release.patches.map((patch) => (
                                            <div key={patch.id} className="gh-box-row">
                                                <code className="gh-code" title={patch.fileName}>
                                                    {patch.fileName}
                                                </code>
                                                <Text size="small" style={{
                                                    color: "var(--fgColor-muted)",
                                                    marginLeft: "auto",
                                                    marginRight: 8,
                                                }}>
                                                    {formatBytes(patch.size)}
                                                </Text>
                                                <Label variant={artifactStateVariant(patch.state)}>
                                                    {ARTIFACT_STATE_LABELS[patch.state]
                                                     ?? patch.state}
                                                </Label>
                                            </div>
                                        ))}
                                    </div>
                                </>
                            )
                            : null}
                    </section>

                    <ReleaseNotesEditor
                        organizationId={organizationId}
                        projectId={projectId}
                        releaseId={release.id}
                        defaultLocale={defaultLocale}
                        supportedLocales={supportedLocales}
                        canManage={canManage}
                        onCoverageChange={handleNotesCoverageChange}
                    />

                    <PublishingPanel
                        organizationId={organizationId}
                        projectId={projectId}
                        releaseId={release.id}
                        channels={channels}
                        targets={targets}
                        missingTargets={missingTargets}
                        canManage={canManage}
                        onSummaryChange={handlePublishingSummaryChange}
                    />
                </div>

                <aside style={{ display: "grid", gap: 16 }}>
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <CheckCircleIcon size={16}/>
                                <span>发布进度</span>
                            </span>
                        </div>
                        <div className="gh-box-body">
                            <div className="gh-checklist">
                                <ChecklistStep
                                    status={allDirectVerified
                                        ? "done"
                                        : directTargets.length > 0
                                            ? "blocker"
                                            : "pending"}
                                >
                                    直接分发产物已验证（{verifiedDirectCount}/{directTargets.length}）
                                </ChecklistStep>
                                <ChecklistStep
                                    status={notesCoverage.defaultFilled
                                        ? "done"
                                        : "pending"}
                                >
                                    默认语言更新日志已填写（{defaultLocale}）
                                </ChecklistStep>
                                <ChecklistStep
                                    status={publishingSummary.hasReadyOrDeployed
                                        ? "done"
                                        : "pending"}
                                >
                                    {publishingSummary.awaitingSignatureCount > 0
                                        ? `待提交清单签名（${publishingSummary.awaitingSignatureCount} 个准备中）`
                                        : "清单准备与验签完成"}
                                </ChecklistStep>
                                <ChecklistStep
                                    status={publishingSummary.deployedCount > 0
                                        ? "done"
                                        : "pending"}
                                >
                                    {publishingSummary.deployedCount > 0
                                        ? `已部署至 ${publishingSummary.deployedCount} 个频道`
                                        : "尚未部署至发布频道"}
                                </ChecklistStep>
                            </div>
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <TagIcon size={16}/>
                                <span>版本信息</span>
                            </span>
                            {canEditDraft
                                ? (
                                    <Button
                                        size="small"
                                        variant="invisible"
                                        leadingVisual={PencilIcon}
                                        onClick={() => setEditOpen(true)}
                                    >
                                        编辑
                                    </Button>
                                )
                                : null}
                        </div>
                        <div className="gh-box-body">
                            <div className="gh-meta-kv-list">
                                <div className="gh-meta-kv">
                                    <span className="gh-meta-kv-label">版本号</span>
                                    <span className="gh-meta-kv-value" style={{ fontWeight: 600 }}>
                                        {release.version}
                                    </span>
                                </div>
                                <div className="gh-meta-kv">
                                    <span className="gh-meta-kv-label">版本代码</span>
                                    <span className="gh-meta-kv-value">
                                        <code className="gh-code">{release.versionCode}</code>
                                    </span>
                                </div>
                                <div className="gh-meta-kv">
                                    <span className="gh-meta-kv-label">版本状态</span>
                                    <span className="gh-meta-kv-value">
                                        <Label variant={releaseStateVariant(release.state)}>
                                            {RELEASE_STATE_LABELS[release.state] ?? release.state}
                                        </Label>
                                    </span>
                                </div>
                                <div className="gh-meta-kv">
                                    <span className="gh-meta-kv-label">创建时间</span>
                                    <span className="gh-meta-kv-value">
                                        {formatDateTime(release.createdAt)}
                                    </span>
                                </div>
                                <div className="gh-meta-kv">
                                    <span className="gh-meta-kv-label">版本 ID</span>
                                    <span className="gh-meta-kv-value">
                                        <code className="gh-code" title={release.id}>
                                            {release.id.slice(0, 8)}…
                                        </code>
                                        <IconButton
                                            aria-label="复制版本 ID"
                                            title="复制完整版本 ID"
                                            icon={CopyIcon}
                                            size="small"
                                            variant="invisible"
                                            onClick={async () => {
                                                if (await copyText(release.id)) {
                                                    showFlash("版本 ID 已复制", "success");
                                                } else {
                                                    showFlash(
                                                        "复制失败，请允许剪贴板权限后重试",
                                                        "danger",
                                                    );
                                                }
                                            }}
                                        />
                                    </span>
                                </div>
                            </div>
                        </div>
                        <div className="gh-box-subheader">
                            <span>内部备注</span>
                            <Text size="small"
                                  style={{ color: "var(--fgColor-muted)", fontWeight: 400 }}>
                                仅管理员可见
                            </Text>
                        </div>
                        <div className="gh-box-body">
                            {release.notes.trim()
                                ? (
                                    <Text size="small" style={{ whiteSpace: "pre-wrap" }}>
                                        {release.notes}
                                    </Text>
                                )
                                : (
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        暂无内部备注。
                                    </Text>
                                )}
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <CpuIcon size={16}/>
                                <span>构建目标覆盖</span>
                                <CounterLabel>
                                    {verifiedDirectCount}/{directTargets.length}
                                </CounterLabel>
                            </span>
                        </div>
                        {targets.length === 0
                            ? (
                                <div className="gh-box-body">
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        项目尚未配置任何构建目标。
                                    </Text>
                                </div>
                            )
                            : (
                                <div className="gh-box-list">
                                    {targets.map((target) => {
                                        const artifact = release.artifacts.find(
                                            (item) => item.targetId === target.id,
                                        );
                                        const isDirect = target.delivery === "direct";
                                        const canQuickUpload = canManage &&
                                                               isDirect &&
                                                               (
                                                                   !artifact || artifact.state
                                                                   === "pending_upload"
                                                                   || artifact.state === "rejected"
                                                               );
                                        return (
                                            <div key={target.id} className="gh-box-row">
                                                <div style={{
                                                    display: "grid",
                                                    gap: 2,
                                                    minWidth: 0,
                                                }}>
                                                    <Text size="small" weight="semibold">
                                                        {target.platform} / {target.arch}
                                                    </Text>
                                                    <Text size="small" style={{
                                                        color: "var(--fgColor-muted)",
                                                        fontSize: 12,
                                                    }}>
                                                        {target.packageFormat} · {isDirect
                                                        ? "直接分发"
                                                        : "外部来源"}
                                                    </Text>
                                                </div>
                                                <div style={{
                                                    alignItems: "center",
                                                    display: "inline-flex",
                                                    gap: 6,
                                                }}>
                                                    {artifact
                                                        ? (
                                                            <Label variant={artifactStateVariant(
                                                                artifact.state)}>
                                                                {ARTIFACT_STATE_LABELS[artifact.state]
                                                                 ?? artifact.state}
                                                            </Label>
                                                        )
                                                        : (
                                                            <Label variant={isDirect
                                                                ? "secondary"
                                                                : "default"}>
                                                                {isDirect
                                                                    ? "未上传"
                                                                    : "免上传"}
                                                            </Label>
                                                        )}
                                                    {canQuickUpload
                                                        ? (
                                                            <Button
                                                                size="small"
                                                                variant="invisible"
                                                                aria-label={`为 ${target.label} 上传安装包`}
                                                                onClick={() => openUpload(target.id)}
                                                            >
                                                                上传
                                                            </Button>
                                                        )
                                                        : null}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                    </section>
                </aside>
            </div>

            {editOpen
                ? (
                    <EditReleaseDialog
                        organizationId={organizationId}
                        projectId={projectId}
                        release={release}
                        onClose={() => setEditOpen(false)}
                        onSaved={() => {
                            setEditOpen(false);
                            router.refresh();
                        }}
                    />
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
                        initialTargetId={uploadTargetId}
                        onClose={() => {
                            setUploadOpen(false);
                            setUploadTargetId(undefined);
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

function EditReleaseDialog(
    {
        organizationId,
        projectId,
        release,
        onClose,
        onSaved,
    }: {
        organizationId: string;
        projectId: string;
        release: ReleaseDetailDto;
        onClose: () => void;
        onSaved: () => void;
    },
) {
    const { showFlash } = useFlash();
    const [version, setVersion] = useState(release.version);
    const [versionCode, setVersionCode] = useState(String(release.versionCode));
    const [notes, setNotes] = useState(release.notes);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const parsedCode = Number(versionCode);
    const isDirty =
        version.trim() !== release.version ||
        parsedCode !== release.versionCode ||
        notes !== release.notes;

    async function handleSubmit() {
        if (pending || !isDirty) {
            return;
        }
        const trimmedVersion = version.trim();
        if (!trimmedVersion) {
            setError("请输入版本号");
            return;
        }
        if (!Number.isInteger(parsedCode) || parsedCode <= 0) {
            setError("版本代码必须是正整数");
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${release.id}`,
                {
                    method: "PATCH",
                    body: JSON.stringify({
                        version: trimmedVersion,
                        versionCode: parsedCode,
                        notes,
                        rowVersion: release.rowVersion,
                    }),
                },
            );
            showFlash("版本信息已更新", "success");
            onSaved();
        } catch (saveError) {
            setError(saveError instanceof Error
                ? saveError.message
                : "保存版本信息失败");
        } finally {
            setPending(false);
        }
    }

    return (
        <FormDialog
            title="编辑版本信息"
            subtitle="仅草稿状态的版本支持修改版本号、版本代码与内部备注。"
            confirmLabel="保存修改"
            width="large"
            pending={pending}
            confirmDisabled={!isDirty || !version.trim() || !versionCode.trim()}
            onCancel={onClose}
            onConfirm={() => void handleSubmit()}
        >
            <div className="gh-dialog-stack">
                {error
                    ? <Banner variant="critical" title={error}/>
                    : null}
                <div className="dialog-grid-2">
                    <FormControl required disabled={pending}>
                        <FormControl.Label>版本号</FormControl.Label>
                        <TextInput
                            block
                            value={version}
                            onChange={(event) => setVersion(event.target.value)}
                            placeholder="2.10.0"
                        />
                        <FormControl.Caption>用于展示与清单标识，如 2.10.0 或
                            2.10.0-beta.1。</FormControl.Caption>
                    </FormControl>
                    <FormControl required disabled={pending}>
                        <FormControl.Label>版本代码</FormControl.Label>
                        <TextInput
                            block
                            type="number"
                            min={1}
                            step={1}
                            value={versionCode}
                            onChange={(event) => setVersionCode(event.target.value)}
                        />
                        <FormControl.Caption>严格递增正整数，客户端用于比较版本新旧。</FormControl.Caption>
                    </FormControl>
                </div>
                <FormControl disabled={pending}>
                    <FormControl.Label>内部备注</FormControl.Label>
                    <Textarea
                        block
                        rows={4}
                        resize="vertical"
                        value={notes}
                        onChange={(event) => setNotes(event.target.value)}
                        placeholder="记录构建来源、测试结论或发布注意事项（仅管理员可见，不会展示给客户端）"
                    />
                </FormControl>
            </div>
        </FormDialog>
    );
}
