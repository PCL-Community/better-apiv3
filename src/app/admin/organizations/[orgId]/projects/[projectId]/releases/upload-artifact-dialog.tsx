"use client";

import { useFlash } from "@/components/admin/flash";
import { detectArtifactFormat } from "@/infrastructure/storage/formats";
import { apiFetch } from "@/lib/api";
import type { JobResponse } from "@/modules/jobs/schemas";
import type { TargetDto } from "@/modules/projects/schemas";
import type { ReleaseDetailDto } from "@/modules/releases/schemas";
import { Banner, Button, Dialog, FormControl, Select, Text } from "@primer/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { JobProgress } from "./job-progress";
import { sha256File, uploadSessionFile, type UploadSessionResponse } from "./upload-session";

type Stage = "idle" | "hashing" | "creating" | "uploading" | "verifying" | "done";

const STAGE_LABELS: Record<Stage, string> = {
    idle: "选择文件",
    hashing: "计算 SHA-256",
    creating: "创建上传会话",
    uploading: "上传分片",
    verifying: "服务端校验",
    done: "完成",
};

export function UploadArtifactDialog(
    {
        organizationId,
        projectId,
        release,
        targets,
        onClose,
    }: {
        organizationId: string;
        projectId: string;
        release: ReleaseDetailDto;
        targets: TargetDto[];
        onClose: () => void;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const directTargets = targets.filter((target) => target.delivery === "direct");
    const [targetId, setTargetId] = useState(directTargets[0]?.id ?? "");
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
            width="large"
            onClose={() => {
                if (!busy) {
                    onClose();
                }
            }}
            footerButtons={[
                {
                    content: "关闭",
                    onClick: onClose,
                    disabled: busy,
                },
            ]}
        >
            <div style={{ display: "grid", gap: 16 }}>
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
                            </Select.Option>
                        ))}
                    </Select>
                </FormControl>
                <FormControl disabled={busy || Boolean(job)}>
                    <FormControl.Label>文件</FormControl.Label>
                    <input
                        type="file"
                        onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                        disabled={busy || Boolean(job)}
                    />
                </FormControl>
                <div style={{ display: "grid", gap: 6 }}>
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <Text size="small">{STAGE_LABELS[stage]}</Text>
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            {progress}%
                        </Text>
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
                                background: "var(--bgColor-accent-emphasis)",
                                height: "100%",
                                width: `${progress}%`,
                            }}
                        />
                    </div>
                </div>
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
                        <div>
                            <Button variant="primary" loading={busy} onClick={() => void upload()}>
                                开始上传
                            </Button>
                        </div>
                    )}
            </div>
        </Dialog>
    );
}
