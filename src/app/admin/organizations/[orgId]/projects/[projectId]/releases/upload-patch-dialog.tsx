"use client";

import { FileDropzone } from "@/components/admin/file-dropzone";
import { useFlash } from "@/components/admin/flash";
import { apiFetch } from "@/lib/api";
import type { JobResponse } from "@/modules/jobs/schemas";
import type { ReleaseDetailDto } from "@/modules/releases/schemas";
import type { VerifiedArtifactCandidate } from "@/modules/releases/service";
import { Banner, Dialog, FormControl, Select, Text } from "@primer/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { JobProgress } from "./job-progress";
import { sha256File, uploadSessionFile, type UploadSessionResponse } from "./upload-session";

type Stage = "idle" | "hashing" | "creating" | "uploading" | "verifying" | "done";

const STAGE_LABELS: Record<Stage, string> = {
    idle: "等待上传",
    hashing: "计算补丁 SHA-256",
    creating: "声明差分补丁",
    uploading: "上传补丁分片",
    verifying: "等待服务端验证",
    done: "上传与验证完成",
};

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
    const [stage, setStage] = useState<Stage>("idle");
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [job, setJob] = useState<JobResponse | null>(null);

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
            setError("请选择基线产物、目标产物和补丁文件");
            return;
        }
        setError(null);
        setStage("hashing");
        setProgress(0);
        try {
            const sha256 = await sha256File(file, setProgress);
            setStage("creating");
            setProgress(0);
            const updated = await apiFetch<ReleaseDetailDto>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${release.id}/patches`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        baseArtifactId: baseArtifact.id,
                        targetArtifactId: targetArtifact.id,
                        fileName: expectedName,
                        size: file.size,
                        sha256,
                    }),
                },
            );
            const patch = updated.patches.find(
                (item) =>
                    item.baseArtifactId === baseArtifact.id &&
                    item.targetArtifactId === targetArtifact.id,
            );
            if (!patch) {
                throw new Error("服务端没有返回补丁记录");
            }
            const session = await apiFetch<UploadSessionResponse>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/upload-sessions`,
                {
                    method: "POST",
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
                onProgress: setProgress,
            });
            setJob(completedJob);
            setStage("verifying");
            showFlash("补丁已上传，服务端正在验证", "success");
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "上传补丁失败");
            setStage("idle");
        }
    }

    const busy = stage === "hashing" || stage === "creating" || stage === "uploading";

    return (
        <Dialog
            title="上传补丁"
            subtitle="为已验证的历史基线产物与当前目标产物关联差分升级包。"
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
                    <FormControl.Label>目标产物</FormControl.Label>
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
                    <FormControl.Label>基线产物</FormControl.Label>
                    <Select
                        block
                        value={baseArtifactId}
                        onChange={(event) => setBaseArtifactId(event.target.value)}
                    >
                        {candidates.length === 0
                            ? <Select.Option value="">暂无同目标历史基线产物</Select.Option>
                            : candidates.map((artifact) => (
                                <Select.Option key={artifact.id} value={artifact.id}>
                                    {artifact.releaseVersion} · {artifact.fileName} ·{" "}
                                    {artifact.sha256.slice(0, 12)}
                                </Select.Option>
                            ))}
                    </Select>
                    <FormControl.Caption>
                        客户端将基于该历史版本产物应用此差分补丁升级到目标产物。
                    </FormControl.Caption>
                </FormControl>
                <FormControl disabled={busy || Boolean(job)}>
                    <FormControl.Label>补丁文件</FormControl.Label>
                    <FileDropzone
                        file={file}
                        disabled={busy || Boolean(job)}
                        placeholder="点击选择差分补丁文件，或拖拽到此处"
                        hint="支持拖拽上传，服务端将自动按目标哈希规则归档"
                        onChange={setFile}
                    />
                </FormControl>
                {expectedName
                    ? (
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">保存文件名</span>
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
                            服务端会在接收后自动应用基线还原测试，验证通过后方可纳入发布清单。
                        </Text>
                    )}
            </div>
        </Dialog>
    );
}
