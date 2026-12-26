"use client";

import { FileDropzone } from "@/components/admin/file-dropzone";
import { useFlash } from "@/components/admin/flash";
import { localizeApiError } from "@/i18n/errors";
import { detectArtifactFormat } from "@/infrastructure/storage/formats";
import { apiFetch } from "@/lib/api";
import type { JobResponse } from "@/modules/jobs/schemas";
import type { TargetDto } from "@/modules/projects/schemas";
import type { ReleaseDetailDto } from "@/modules/releases/schemas";
import { Banner, Dialog, FormControl, Select, Text } from "@primer/react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { JobProgress } from "./job-progress";
import { sha256File, uploadSessionFile, type UploadSessionResponse } from "./upload-session";

type Stage = "idle" | "hashing" | "creating" | "uploading" | "verifying" | "done";

export function UploadArtifactDialog(
    {
        organizationId,
        projectId,
        release,
        targets,
        initialTargetId,
        onClose,
    }: {
        organizationId: string;
        projectId: string;
        release: ReleaseDetailDto;
        targets: TargetDto[];
        initialTargetId?: string;
        onClose: () => void;
    },
) {
    const t = useTranslations("Releases");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const router = useRouter();
    const { showFlash } = useFlash();
    const directTargets = targets.filter((target) => target.delivery === "direct");
    const firstMissingTarget = directTargets.find(
        (target) =>
            !release.artifacts.some(
                (artifact) => artifact.targetId === target.id && artifact.state === "verified",
            ),
    );
    const [targetId, setTargetId] = useState(
        initialTargetId ?? firstMissingTarget?.id ?? directTargets[0]?.id ?? "",
    );
    const [file, setFile] = useState<File | null>(null);
    const transfer = useRef<AbortController | null>(null);
    useEffect(() => () => transfer.current?.abort(), []);
    const [stage, setStage] = useState<Stage>("idle");
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [job, setJob] = useState<JobResponse | null>(null);

    const stageLabels: Record<Stage, string> = {
        idle: t("uploadStageIdle"),
        hashing: t("uploadArtifactStageHashing"),
        creating: t("uploadArtifactStageCreating"),
        uploading: t("uploadArtifactStageUploading"),
        verifying: t("uploadArtifactStageVerifying"),
        done: t("uploadArtifactStageDone"),
    };

    async function upload() {
        if (!file || !targetId) {
            setError(t("uploadArtifactMissingInput"));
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
            const head = new Uint8Array(await file.slice(0, 512).arrayBuffer());
            const format = detectArtifactFormat(file.name, head);
            if (!format) {
                throw new Error(t("uploadArtifactUnknownFormat"));
            }

            setStage("creating");
            setProgress(0);
            const existing = release.artifacts.find(
                (artifact) => artifact.targetId === targetId,
            );
            if (existing && existing.state !== "pending_upload" && existing.state !== "rejected") {
                throw new Error(t("uploadArtifactAlreadyVerified"));
            }
            const declaration = {
                targetId,
                fileName: file.name,
                size: file.size,
                sha256,
                format,
            };
            const updatedRelease = existing
                ? await apiFetch<ReleaseDetailDto>(
                    `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${release.id}/artifacts/${existing.id}`,
                    { method: "PATCH", signal, body: JSON.stringify(declaration) },
                )
                : await apiFetch<ReleaseDetailDto>(
                    `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${release.id}/artifacts`,
                    { method: "POST", signal, body: JSON.stringify(declaration) },
                );
            const artifact = updatedRelease.artifacts.find(
                (item) => item.targetId === targetId,
            );
            if (!artifact) {
                throw new Error(t("uploadArtifactMissingRecord"));
            }

            const uploadSession = await apiFetch<UploadSessionResponse>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/upload-sessions`,
                {
                    method: "POST",
                    signal,
                    body: JSON.stringify({ purpose: "artifact", artifactId: artifact.id }),
                },
            );

            setStage("uploading");
            setProgress(0);
            const completedJob = await uploadSessionFile({
                organizationId,
                projectId,
                session: uploadSession,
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
            showFlash(t("uploadArtifactCompletedFlash"), "success");
            router.refresh();
        } catch (submitError) {
            if (!signal.aborted) {
                setError(localizeApiError(submitError, tApiErrors, t("uploadFailed")));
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
            title={t("uploadArtifactButton")}
            subtitle={t("uploadArtifactSubtitle")}
            width="large"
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
                            disabled: busy || !file || !targetId,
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
                    <FormControl.Label>{t("targetLabel")}</FormControl.Label>
                    <Select
                        block
                        value={targetId}
                        onChange={(event) => setTargetId(event.target.value)}
                    >
                        {directTargets.map((target) => (
                            <Select.Option key={target.id} value={target.id}>
                                {target.platform} / {target.arch} / {target.packageFormat}
                                {target.label
                                    ? ` (${target.label})`
                                    : ""}
                            </Select.Option>
                        ))}
                    </Select>
                    <FormControl.Caption>
                        {t("directTargetsOnlyCaption")}
                    </FormControl.Caption>
                </FormControl>
                <FormControl disabled={busy || Boolean(job)}>
                    <FormControl.Label>{t("artifactFileLabel")}</FormControl.Label>
                    <FileDropzone
                        file={file}
                        disabled={busy || Boolean(job)}
                        placeholder={t("artifactDropzonePlaceholder")}
                        hint={t("artifactDropzoneHint")}
                        onChange={setFile}
                    />
                </FormControl>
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
                            {t("uploadArtifactWaitHint")}
                        </Text>
                    )}
            </div>
        </Dialog>
    );
}
