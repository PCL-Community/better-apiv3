"use client";

import { FileDropzone } from "@/components/admin/file-dropzone";
import { useFlash } from "@/components/admin/flash";
import { detectArtifactFormat } from "@/infrastructure/storage/formats";
import { apiFetch } from "@/lib/api";
import type { JobResponse } from "@/modules/jobs/schemas";
import type { TargetDto } from "@/modules/projects/schemas";
import type { ReleaseDetailDto } from "@/modules/releases/schemas";
import { Banner, Dialog, FormControl, Select, Text } from "@primer/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { JobProgress } from "./job-progress";
import { sha256File, uploadSessionFile, type UploadSessionResponse } from "./upload-session";

type Stage = "idle" | "hashing" | "creating" | "uploading" | "verifying" | "done";

const STAGE_LABELS: Record<Stage, string> = {
    idle: "等待上传",
    hashing: "计算文件 SHA-256",
    creating: "创建上传会话",
    uploading: "上传文件分片",
    verifying: "等待服务端校验",
    done: "上传与校验完成",
};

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
    const [stage, setStage] = useState<Stage>("idle");
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [job, setJob] = useState<JobResponse | null>(null);

    async function upload() {
        if (!file || !targetId) {
            setError("请选择目标和文件");
            return;
        }
        setError(null);
        setStage("hashing");
        setProgress(0);
        try {
            const sha256 = await sha256File(file, setProgress);
            const head = new Uint8Array(await file.slice(0, 512).arrayBuffer());
            const format = detectArtifactFormat(file.name, head);
            if (!format) {
                throw new Error("无法识别文件格式");
            }

            setStage("creating");
            setProgress(0);
            const existing = release.artifacts.find(
                (artifact) => artifact.targetId === targetId,
            );
            if (existing && existing.state !== "pending_upload" && existing.state !== "rejected") {
                throw new Error("该目标已有已验证产物，不能覆盖");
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
                    { method: "PATCH", body: JSON.stringify(declaration) },
                )
                : await apiFetch<ReleaseDetailDto>(
                    `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${release.id}/artifacts`,
                    { method: "POST", body: JSON.stringify(declaration) },
                );
            const artifact = updatedRelease.artifacts.find(
                (item) => item.targetId === targetId,
            );
            if (!artifact) {
                throw new Error("服务端没有返回产物记录");
            }

            const uploadSession = await apiFetch<UploadSessionResponse>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/upload-sessions`,
                {
                    method: "POST",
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
                onProgress: setProgress,
            });
            setJob(completedJob);
            setStage("verifying");
            showFlash("上传完成，服务端正在校验", "success");
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "上传失败");
            setStage("idle");
        }
    }

    const busy = stage === "hashing" || stage === "creating" || stage === "uploading";

    return (
        <Dialog
            title="上传产物"
            subtitle="浏览器会先计算文件校验和，再分片直传至对象存储并触发服务端校验。"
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
                            content: "关闭",
                            buttonType: "primary",
                            onClick: onClose,
                            disabled: busy,
                        },
                    ]
                    : [
                        {
                            content: "关闭",
                            onClick: onClose,
                            disabled: busy,
                        },
                        {
                            content: "开始上传",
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
                    <FormControl.Label>目标</FormControl.Label>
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
                        仅显示采用直接分发模式的构建目标。
                    </FormControl.Caption>
                </FormControl>
                <FormControl disabled={busy || Boolean(job)}>
                    <FormControl.Label>产物文件</FormControl.Label>
                    <FileDropzone
                        file={file}
                        disabled={busy || Boolean(job)}
                        placeholder="点击选择产物文件，或拖拽到此处"
                        hint="系统会自动检测安装包格式并计算 SHA-256"
                        onChange={setFile}
                    />
                </FormControl>
                {stage !== "idle"
                    ? (
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{STAGE_LABELS[stage]}</span>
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
                                if (terminalJob.state === "succeeded") {
                                    setStage("done");
                                    router.refresh();
                                }
                            }}
                        />
                    )
                    : (
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            上传过程中请勿关闭当前页面；校验通过后产物状态将更新为已验证。
                        </Text>
                    )}
            </div>
        </Dialog>
    );
}
