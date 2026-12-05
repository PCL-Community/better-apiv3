"use client";

import { useFlash } from "@/components/admin/flash";
import { apiFetch } from "@/lib/api";
import type { JobResponse } from "@/modules/jobs/schemas";
import type { ReleaseDetailDto } from "@/modules/releases/schemas";
import type { VerifiedArtifactCandidate } from "@/modules/releases/service";
import { Banner, Button, Dialog, FormControl, Select, Text } from "@primer/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { JobProgress } from "./job-progress";
import { sha256File, uploadSessionFile, type UploadSessionResponse } from "./upload-session";

type Stage = "idle" | "hashing" | "creating" | "uploading" | "verifying" | "done";

const STAGE_LABELS: Record<Stage, string> = {
    idle: "选择文件",
    hashing: "计算 SHA-256",
    creating: "声明补丁",
    uploading: "上传补丁",
    verifying: "服务端验证",
    done: "完成",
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
                <FormControl disabled={busy || Boolean(job)}>
                    <FormControl.Label>基线产物</FormControl.Label>
                    <Select
                        block
                        value={baseArtifactId}
                        onChange={(event) => setBaseArtifactId(event.target.value)}
                    >
                        {candidates.map((artifact) => (
                            <Select.Option key={artifact.id} value={artifact.id}>
                                {artifact.releaseVersion} · {artifact.fileName} ·{" "}
                                {artifact.sha256.slice(0, 12)}
                            </Select.Option>
                        ))}
                    </Select>
                </FormControl>
                <FormControl disabled={busy || Boolean(job)}>
                    <FormControl.Label>补丁文件</FormControl.Label>
                    <input
                        type="file"
                        onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                        disabled={busy || Boolean(job)}
                    />
                    {expectedName
                        ? (
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                上传后会保存为 {expectedName}
                            </Text>
                        )
                        : null}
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
                            <Button
                                variant="primary"
                                loading={busy}
                                disabled={!expectedName || candidates.length === 0}
                                onClick={() => void upload()}
                            >
                                开始上传
                            </Button>
                        </div>
                    )}
            </div>
        </Dialog>
    );
}
