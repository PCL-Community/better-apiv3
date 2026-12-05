"use client";

import { EmptyState } from "@/components/admin/empty-state";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { localizeApiError } from "@/i18n/errors";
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
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import React, { useCallback, useState } from "react";

import { MirrorStateDialog } from "./mirror-state-dialog";
import { PublishingPanel, type PublishingSummary } from "./publishing-panel";
import { type ReleaseNotesCoverage, ReleaseNotesEditor } from "./release-notes-editor";
import { UploadArtifactDialog } from "./upload-artifact-dialog";
import { UploadPatchDialog } from "./upload-patch-dialog";

type Artifact = ReleaseDetailDto["artifacts"][number];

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
    const t = useTranslations("Releases");
    const tCommon = useTranslations("Common");
    const locale = useLocale();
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

    const artifactStateLabels: Record<string, string> = {
        pending_upload: t("artifactStatePendingUpload"),
        verifying: t("artifactStateVerifying"),
        verified: t("artifactStateVerified"),
        rejected: t("artifactStateRejected"),
    };

    const releaseStateLabels: Record<string, string> = {
        draft: t("stateDraft"),
        processing: t("stateProcessing"),
        ready: t("stateReady"),
        failed: t("stateFailed"),
    };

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
                        {releaseStateLabels[release.state] ?? release.state}
                    </Label>
                    <code className="gh-code">#{release.versionCode}</code>
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        {t("updatedAt", { time: formatDateTime(release.updatedAt, locale) })}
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
                                {t("editReleaseInfo")}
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
                                <span>{t("artifactsTitle")}</span>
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
                                                ? t("uploadPatchEnabledTitle")
                                                : t("uploadPatchDisabledTitle")}
                                            onClick={() => {
                                                setError(null);
                                                setPatchOpen(true);
                                            }}
                                            disabled={!canUploadPatch}
                                        >
                                            {t("uploadPatchButton")}
                                        </Button>
                                        <Button
                                            size="small"
                                            variant="primary"
                                            leadingVisual={UploadIcon}
                                            onClick={() => openUpload(undefined)}
                                        >
                                            {t("uploadArtifactButton")}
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
                                        title={t("artifactsEmptyTitle")}
                                        description={t("artifactsEmptyDesc")}
                                    />
                                </div>
                            )
                            : (
                                <div className="gh-table-wrap">
                                    <table className="gh-table"
                                           aria-label={t("artifactTableAriaLabel")}>
                                        <thead>
                                        <tr>
                                            <th>{t("colTarget")}</th>
                                            <th>{t("colFileAndChecksum")}</th>
                                            <th>{t("colSize")}</th>
                                            <th>{t("colState")}</th>
                                            {canManage
                                                ? <th
                                                    style={{ textAlign: "right" }}>{t("colActions")}</th>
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
                                                                    aria-label={t(
                                                                        "copyArtifactShaAriaLabel")}
                                                                    title={t("copyFullShaTitle")}
                                                                    icon={CopyIcon}
                                                                    size="small"
                                                                    variant="invisible"
                                                                    onClick={async () => {
                                                                        if (await copyText(artifact.sha256)) {
                                                                            showFlash(
                                                                                t("artifactShaCopiedFlash"),
                                                                                "success",
                                                                            );
                                                                        } else {
                                                                            showFlash(
                                                                                tCommon("copyFailed"),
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
                                                            {artifactStateLabels[artifact.state]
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
                                                                        {formatDateTime(
                                                                            artifact.verifiedAt,
                                                                            locale,
                                                                        )}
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
                                                                        {t("mirrorStateButton")}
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
                                                                            {t("reuploadButton")}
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
                                            <span>{t("patchesTitle")}</span>
                                            <CounterLabel>{release.patches.length}</CounterLabel>
                                        </span>
                                        <Text size="small" style={{
                                            color: "var(--fgColor-muted)",
                                            fontWeight: 400,
                                        }}>
                                            {t("patchesSubtitle")}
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
                                                    {artifactStateLabels[patch.state]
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
                                <span>{t("progressTitle")}</span>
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
                                    {t("checklistDirectArtifacts", {
                                        verified: verifiedDirectCount,
                                        total: directTargets.length,
                                    })}
                                </ChecklistStep>
                                <ChecklistStep
                                    status={notesCoverage.defaultFilled
                                        ? "done"
                                        : "pending"}
                                >
                                    {t("checklistDefaultNotes", { locale: defaultLocale })}
                                </ChecklistStep>
                                <ChecklistStep
                                    status={publishingSummary.hasReadyOrDeployed
                                        ? "done"
                                        : "pending"}
                                >
                                    {publishingSummary.awaitingSignatureCount > 0
                                        ? t("checklistAwaitingSignatures", {
                                            count: publishingSummary.awaitingSignatureCount,
                                        })
                                        : t("checklistManifestReady")}
                                </ChecklistStep>
                                <ChecklistStep
                                    status={publishingSummary.deployedCount > 0
                                        ? "done"
                                        : "pending"}
                                >
                                    {publishingSummary.deployedCount > 0
                                        ? t("checklistDeployedChannels", {
                                            count: publishingSummary.deployedCount,
                                        })
                                        : t("checklistNotDeployed")}
                                </ChecklistStep>
                            </div>
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <TagIcon size={16}/>
                                <span>{t("releaseInfoTitle")}</span>
                            </span>
                            {canEditDraft
                                ? (
                                    <Button
                                        size="small"
                                        variant="invisible"
                                        leadingVisual={PencilIcon}
                                        onClick={() => setEditOpen(true)}
                                    >
                                        {tCommon("edit")}
                                    </Button>
                                )
                                : null}
                        </div>
                        <div className="gh-box-body">
                            <div className="gh-meta-kv-list">
                                <div className="gh-meta-kv">
                                    <span className="gh-meta-kv-label">{t("versionLabel")}</span>
                                    <span className="gh-meta-kv-value" style={{ fontWeight: 600 }}>
                                        {release.version}
                                    </span>
                                </div>
                                <div className="gh-meta-kv">
                                    <span
                                        className="gh-meta-kv-label">{t("versionCodeLabel")}</span>
                                    <span className="gh-meta-kv-value">
                                        <code className="gh-code">{release.versionCode}</code>
                                    </span>
                                </div>
                                <div className="gh-meta-kv">
                                    <span
                                        className="gh-meta-kv-label">{t("metaVersionState")}</span>
                                    <span className="gh-meta-kv-value">
                                        <Label variant={releaseStateVariant(release.state)}>
                                            {releaseStateLabels[release.state] ?? release.state}
                                        </Label>
                                    </span>
                                </div>
                                <div className="gh-meta-kv">
                                    <span className="gh-meta-kv-label">{t("metaCreatedAt")}</span>
                                    <span className="gh-meta-kv-value">
                                        {formatDateTime(release.createdAt, locale)}
                                    </span>
                                </div>
                                <div className="gh-meta-kv">
                                    <span className="gh-meta-kv-label">{t("metaReleaseId")}</span>
                                    <span className="gh-meta-kv-value">
                                        <code className="gh-code" title={release.id}>
                                            {release.id.slice(0, 8)}…
                                        </code>
                                        <IconButton
                                            aria-label={t("copyReleaseIdAriaLabel")}
                                            title={t("copyFullReleaseIdTitle")}
                                            icon={CopyIcon}
                                            size="small"
                                            variant="invisible"
                                            onClick={async () => {
                                                if (await copyText(release.id)) {
                                                    showFlash(t("releaseIdCopiedFlash"), "success");
                                                } else {
                                                    showFlash(
                                                        tCommon("copyFailed"),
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
                            <span>{t("internalNotesTitle")}</span>
                            <Text size="small"
                                  style={{ color: "var(--fgColor-muted)", fontWeight: 400 }}>
                                {t("internalNotesAdminOnly")}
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
                                        {t("internalNotesEmpty")}
                                    </Text>
                                )}
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <CpuIcon size={16}/>
                                <span>{t("targetCoverageTitle")}</span>
                                <CounterLabel>
                                    {verifiedDirectCount}/{directTargets.length}
                                </CounterLabel>
                            </span>
                        </div>
                        {targets.length === 0
                            ? (
                                <div className="gh-box-body">
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        {t("noTargetsConfigured")}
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
                                                        ? t("deliveryDirect")
                                                        : t("deliveryExternal")}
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
                                                                {artifactStateLabels[artifact.state]
                                                                 ?? artifact.state}
                                                            </Label>
                                                        )
                                                        : (
                                                            <Label variant={isDirect
                                                                ? "secondary"
                                                                : "default"}>
                                                                {isDirect
                                                                    ? t("targetNotUploaded")
                                                                    : t("targetUploadExempt")}
                                                            </Label>
                                                        )}
                                                    {canQuickUpload
                                                        ? (
                                                            <Button
                                                                size="small"
                                                                variant="invisible"
                                                                aria-label={t(
                                                                    "quickUploadAriaLabel",
                                                                    {
                                                                        label: target.label
                                                                               ?? `${target.platform} / ${target.arch}`,
                                                                    },
                                                                )}
                                                                onClick={() => openUpload(target.id)}
                                                            >
                                                                {t("quickUploadButton")}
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
    const t = useTranslations("Releases");
    const tApiErrors = useTranslations("ApiErrors");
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
            setError(t("editVersionRequired"));
            return;
        }
        if (!Number.isInteger(parsedCode) || parsedCode <= 0) {
            setError(t("editVersionCodeInvalid"));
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
            showFlash(t("editSavedFlash"), "success");
            onSaved();
        } catch (saveError) {
            setError(localizeApiError(saveError, tApiErrors, t("editSaveFailed")));
        } finally {
            setPending(false);
        }
    }

    return (
        <FormDialog
            title={t("editDialogTitle")}
            subtitle={t("editDialogSubtitle")}
            confirmLabel={t("editSaveConfirm")}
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
                        <FormControl.Label>{t("versionLabel")}</FormControl.Label>
                        <TextInput
                            block
                            value={version}
                            onChange={(event) => setVersion(event.target.value)}
                            placeholder="2.10.0"
                        />
                        <FormControl.Caption>{t("editVersionCaption")}</FormControl.Caption>
                    </FormControl>
                    <FormControl required disabled={pending}>
                        <FormControl.Label>{t("versionCodeLabel")}</FormControl.Label>
                        <TextInput
                            block
                            type="number"
                            min={1}
                            step={1}
                            value={versionCode}
                            onChange={(event) => setVersionCode(event.target.value)}
                        />
                        <FormControl.Caption>{t("editVersionCodeCaption")}</FormControl.Caption>
                    </FormControl>
                </div>
                <FormControl disabled={pending}>
                    <FormControl.Label>{t("internalNotesTitle")}</FormControl.Label>
                    <Textarea
                        block
                        rows={4}
                        resize="vertical"
                        value={notes}
                        onChange={(event) => setNotes(event.target.value)}
                        placeholder={t("editNotesPlaceholder")}
                    />
                </FormControl>
            </div>
        </FormDialog>
    );
}
