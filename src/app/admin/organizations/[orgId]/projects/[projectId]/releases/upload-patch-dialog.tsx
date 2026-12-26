"use client";

import { FileDropzone } from "@/components/admin/file-dropzone";
import { useFlash } from "@/components/admin/flash";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import type { JobResponse } from "@/modules/jobs/schemas";
import type { ReleaseDetailDto } from "@/modules/releases/schemas";
import type { VerifiedArtifactCandidate } from "@/modules/releases/service";
import { Banner, Dialog, FormControl, Select, Text } from "@primer/react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { JobProgress } from "./job-progress";
import { sha256File, uploadSessionFile, type UploadSessionResponse } from "./upload-session";

type Stage = "idle" | "hashing" | "creating" | "uploading" | "verifying" | "done";

export function UploadPatchDialog(
    {
        organizationId,
        projectId,
        release,
        baseArtifacts,
        onClose,
    }: {
        organizationId: string;
        projectId: string;
        release: ReleaseDetailDto;
        baseArtifacts: VerifiedArtifactCandidate[];
        onClose: () => void;
    },
) {
    const t = useTranslations("Releases");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const router = useRouter();
    const { showFlash } = useFlash();
    const targetArtifacts = release.artifacts.filter(
        (artifact) => artifact.state === "verified",
    );
    const [targetArtifactId, setTargetArtifactId] = useState(
        targetArtifacts[0]?.id ?? "",
    );
    const targetArtifact = release.artifacts.find(
        (artifact) => artifact.id === targetArtifactId,
    );
    const candidates = baseArtifacts.filter(
        (artifact) =>
            artifact.targetId === targetArtifact?.targetId &&
            artifact.id !== targetArtifact?.id,
    );
    const [baseArtifactId, setBaseArtifactId] = useState(candidates[0]?.id ?? "");
    const [file, setFile] = useState<File | null>(null);
    const transfer = useRef<AbortController | null>(null);
    useEffect(() => () => transfer.current?.abort(), []);
    const [stage, setStage] = useState<Stage>("idle");
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [job, setJob] = useState<JobResponse | null>(null);

    const stageLabels: Record<Stage, string> = {
        idle: t("uploadStageIdle"),
        hashing: t("uploadPatchStageHashing"),
        creating: t("uploadPatchStageCreating"),
        uploading: t("uploadPatchStageUploading"),
        verifying: t("uploadPatchStageVerifying"),
        done: t("uploadPatchStageDone"),
    };

    const baseArtifact = candidates.find((artifact) => artifact.id === baseArtifactId);
    const expectedName =
        baseArtifact && targetArtifact?.verifiedSha256
            ? `${baseArtifact.sha256}_${targetArtifact.verifiedSha256}.patch`
            : null;

    function changeTarget(nextId: string) {
        setTargetArtifactId(nextId);
        const nextTarget = release.artifacts.find((artifact) => artifact.id === nextId);
        const nextCandidates = baseArtifacts.filter(
            (artifact) =>
                artifact.targetId === nextTarget?.targetId && artifact.id !== nextId,
        );
        setBaseArtifactId(nextCandidates[0]?.id ?? "");
        setError(null);
    }

    async function upload() {
        if (!file || !baseArtifact || !targetArtifact || !expectedName) {
            setError(t("uploadPatchMissingInput"));
            return;
        }
        setError(null);
        const controller = new AbortController();
        transfer.current = controller;
        const { signal } = controller;
        setStage("hashing");
        setProgress(0);
        try {
            const sha256 = await sha256File(file, setProgress, signal);
            setStage("creating");
            setProgress(0);
            const matches = (item: ReleaseDetailDto["patches"][number]) =>
                item.baseArtifactId === baseArtifact.id &&
                item.targetArtifactId === targetArtifact.id;
            let patch = release.patches.find(matches);
            if (!patch) {
                const updated = await apiFetch<ReleaseDetailDto>(
                    `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${release.id}/patches`,
                    {
                        method: "POST",
                        signal,
                        body: JSON.stringify({
                            baseArtifactId: baseArtifact.id,
                            targetArtifactId: targetArtifact.id,
                            fileName: expectedName,
                            size: file.size,
                            sha256,
                        }),
                    },
                );
                patch = updated.patches.find(matches);
            }
            if (!patch) {
                throw new Error(t("uploadPatchMissingRecord"));
            }
            if (patch.state !== "pending_upload" && patch.state !== "rejected") {
                throw new Error(tApiErrors("PATCH_NOT_UPLOADABLE"));
            }
            if (patch.size !== file.size || patch.sha256 !== sha256) {
                throw new Error(tApiErrors("PATCH_EXISTS"));
            }
            const session = await apiFetch<UploadSessionResponse>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/upload-sessions`,
                {
                    method: "POST",
                    signal,
                    body: JSON.stringify({ purpose: "patch", patchId: patch.id }),
                },
            );
            setStage("uploading");
            setProgress(0);
            const completedJob = await uploadSessionFile({
                organizationId,
                projectId,
                session,
                file,
                signal,
                onProgress: setProgress,
                errors: {
                    missingPresignedPartUrl: t("uploadMissingPresignedPartUrl"),
                    partUploadFailed: (partNumber) => t("uploadPartFailed", { partNumber }),
                    missingStorageEtag: t("uploadMissingEtag"),
                },
            });
            setJob(completedJob);
            setStage("verifying");
            showFlash(t("uploadPatchCompletedFlash"), "success");
            router.refresh();
        } catch (submitError) {
            if (!signal.aborted) {
                setError(localizeApiError(submitError, tApiErrors, t("uploadPatchFailed")));
            }
            setStage("idle");
            router.refresh();
        } finally {
            transfer.current = null;
        }
    }

    const busy = stage === "hashing" || stage === "creating" || stage === "uploading";

    return (
        <Dialog
            title={t("uploadPatchButton")}
            subtitle={t("uploadPatchSubtitle")}
            width="xlarge"
            onClose={() => {
                if (!busy) {
                    onClose();
                }
            }}
            footerButtons={
                job
                    ? [
                        {
                            content: tCommon("close"),
                            buttonType: "primary",
                            onClick: onClose,
                            disabled: busy,
                        },
                    ]
                    : [
                        {
                            content: busy
                                ? tCommon("cancel")
                                : tCommon("close"),
                            onClick: () => {
                                if (busy) {
                                    transfer.current?.abort();
                                } else {
                                    onClose();
                                }
                            },
                        },
                        {
                            content: t("startUploadButton"),
                            buttonType: "primary",
                            loading: busy,
                            disabled: busy || !file || !expectedName || candidates.length === 0,
                            onClick: () => void upload(),
                        },
                    ]
            }
        >
            <div className="gh-dialog-stack">
                {error
                    ? <Banner variant="critical" title={error}/>
                    : null}
                <FormControl disabled={busy || Boolean(job)}>
                    <FormControl.Label>{t("targetArtifactLabel")}</FormControl.Label>
                    <Select
                        block
                        value={targetArtifactId}
                        onChange={(event) => changeTarget(event.target.value)}
                    >
                        {targetArtifacts.map((artifact) => (
                            <Select.Option key={artifact.id} value={artifact.id}>
                                {artifact.fileName} · {artifact.target.platform} /{" "}
                                {artifact.target.arch} / {artifact.target.packageFormat}
                            </Select.Option>
                        ))}
                    </Select>
                </FormControl>
                <FormControl disabled={busy || Boolean(job) || candidates.length === 0}>
                    <FormControl.Label>{t("baseArtifactLabel")}</FormControl.Label>
                    <Select
                        block
                        value={baseArtifactId}
                        onChange={(event) => setBaseArtifactId(event.target.value)}
                    >
                        {candidates.length === 0
                            ? <Select.Option value="">{t("noBaseArtifactsOption")}</Select.Option>
                            : candidates.map((artifact) => (
                                <Select.Option key={artifact.id} value={artifact.id}>
                                    {artifact.releaseVersion} · {artifact.fileName} ·{" "}
                                    {artifact.sha256.slice(0, 12)}
                                </Select.Option>
                            ))}
                    </Select>
                    <FormControl.Caption>
                        {t("baseArtifactCaption")}
                    </FormControl.Caption>
                </FormControl>
                <FormControl disabled={busy || Boolean(job)}>
                    <FormControl.Label>{t("patchFileLabel")}</FormControl.Label>
                    <FileDropzone
                        file={file}
                        disabled={busy || Boolean(job)}
                        placeholder={t("patchDropzonePlaceholder")}
                        hint={t("patchDropzoneHint")}
                        onChange={setFile}
                    />
                </FormControl>
                {expectedName
                    ? (
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span
                                    className="gh-dialog-kv-label">{t("patchSavedFileNameLabel")}</span>
                                <span className="gh-dialog-kv-value">
                                    <code className="gh-code">{expectedName}</code>
                                </span>
                            </div>
                        </div>
                    )
                    : null}
                {stage !== "idle"
                    ? (
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{stageLabels[stage]}</span>
                                <span className="gh-dialog-kv-value">{progress}%</span>
                            </div>
                            <div
                                style={{
                                    background: "var(--bgColor-neutral-muted)",
                                    borderRadius: 999,
                                    height: 6,
                                    overflow: "hidden",
                                }}
                            >
                                <div
                                    style={{
                                        background: stage === "done"
                                            ? "var(--bgColor-success-emphasis)"
                                            : "var(--bgColor-accent-emphasis)",
                                        height: "100%",
                                        transition: "width 120ms ease",
                                        width: `${stage === "done"
                                            ? 100
                                            : progress}%`,
                                    }}
                                />
                            </div>
                        </div>
                    )
                    : null}
                {job
                    ? (
                        <JobProgress
                            organizationId={organizationId}
                            projectId={projectId}
                            job={job}
                            canManage
                            onTerminal={(terminalJob) => {
                                setStage(terminalJob.state === "succeeded"
                                    ? "done"
                                    : "idle");
                                router.refresh();
                            }}
                        />
                    )
                    : (
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            {t("uploadPatchWaitHint")}
                        </Text>
                    )}
            </div>
        </Dialog>
    );
}
