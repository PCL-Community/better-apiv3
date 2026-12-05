"use client";

import { useFlash } from "@/components/admin/flash";
import { apiFetch } from "@/lib/api";
import type { JobResponse } from "@/modules/jobs/schemas";
import { Button, Label, Text } from "@primer/react";
import { useEffect, useRef, useState } from "react";

const STATE_LABELS: Record<string, string> = {
    queued: "排队中",
    running: "执行中",
    succeeded: "已完成",
    failed: "失败",
    cancelled: "已取消",
};

const STAGE_LABELS: Record<string, string> = {
    reading_format: "检查格式",
    hashing: "计算哈希",
    promoting: "转正",
    downloading: "下载",
    applying_patch: "应用补丁",
    done: "完成",
};

export function JobProgress(
    {
        organizationId,
        projectId,
        job: initialJob,
        canManage,
        onTerminal,
    }: {
        organizationId: string;
        projectId: string;
        job: JobResponse;
        canManage: boolean;
        onTerminal?: (job: JobResponse) => void;
    },
) {
    const { showFlash } = useFlash();
    const [job, setJob] = useState(initialJob);
    const [pending, setPending] = useState(false);
    const terminalRef = useRef(false);
    const basePath = `/api/v3/organizations/${organizationId}/projects/${projectId}/jobs/${initialJob.id}`;

    useEffect(() => {
        if (terminalRef.current) {
            return;
        }
        const source = new EventSource(`${basePath}/events`);
        const handleSnapshot = (event: MessageEvent) => {
            const next = JSON.parse(event.data) as JobResponse;
            setJob(next);
            if (["succeeded", "failed", "cancelled"].includes(next.state)) {
                terminalRef.current = true;
                source.close();
                onTerminal?.(next);
            }
        };
        source.addEventListener("snapshot", handleSnapshot as EventListener);
        let interval: number | undefined;
        source.onerror = () => {
            source.close();
            if (interval !== undefined || terminalRef.current) {
                return;
            }
            interval = window.setInterval(async () => {
                try {
                    const next = await apiFetch<JobResponse>(basePath);
                    setJob(next);
                    if (["succeeded", "failed", "cancelled"].includes(next.state)) {
                        terminalRef.current = true;
                        if (interval !== undefined) {
                            window.clearInterval(interval);
                        }
                        onTerminal?.(next);
                    }
                } catch {
                    // keep polling while the job endpoint is temporarily unavailable
                }
            }, 3_000);
        };
        return () => {
            source.close();
            if (interval !== undefined) {
                window.clearInterval(interval);
            }
        };
    }, [basePath, onTerminal]);

    async function act(action: "cancellations" | "retries") {
        if (pending) {
            return;
        }
        setPending(true);
        try {
            const next = await apiFetch<JobResponse>(`${basePath}/${action}`, { method: "POST" });
            setJob(next);
            showFlash(action === "cancellations"
                ? "已请求取消"
                : "任务已重新排队", "success");
        } catch (error) {
            showFlash(error instanceof Error
                ? error.message
                : "操作失败", "danger");
        } finally {
            setPending(false);
        }
    }

    const terminal = ["succeeded", "failed", "cancelled"].includes(job.state);
    return (
        <div
            style={{
                border: "1px solid var(--borderColor-default)",
                borderRadius: "var(--borderRadius-medium)",
                display: "grid",
                gap: 8,
                padding: 12,
            }}
        >
            <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
                <Label
                    variant={
                        job.state === "succeeded"
                            ? "success"
                            : job.state === "failed"
                                ? "danger"
                                : job.state === "cancelled"
                                    ? "secondary"
                                    : "attention"
                    }
                >
                    {STATE_LABELS[job.state] ?? job.state}
                </Label>
                <Text size="small">
                    {STAGE_LABELS[job.stage ?? ""] ?? job.stage ?? "等待执行"}
                </Text>
                {job.progress !== null
                    ? (
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            {job.progress}%
                        </Text>
                    )
                    : null}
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
                        background:
                            job.state === "failed"
                                ? "var(--bgColor-danger-emphasis)"
                                : job.state === "cancelled"
                                    ? "var(--bgColor-neutral-emphasis)"
                                    : job.state === "succeeded"
                                        ? "var(--bgColor-success-emphasis)"
                                        : "var(--bgColor-accent-emphasis)",
                        height: "100%",
                        transition: "width 200ms ease",
                        width: `${job.progress ?? 0}%`,
                    }}
                />
            </div>
            {job.errorCode
                ? (
                    <Text size="small" style={{ color: "var(--fgColor-danger)" }}>
                        {job.errorCode}: {job.errorMessage}
                    </Text>
                )
                : null}
            {canManage && !terminal
                ? (
                    <div>
                        <Button
                            size="small"
                            variant="invisible"
                            loading={pending}
                            onClick={() => void act("cancellations")}
                        >
                            取消任务
                        </Button>
                    </div>
                )
                : null}
            {canManage && (
                job.state === "failed" || job.state === "cancelled"
            )
                ? (
                    <div>
                        <Button
                            size="small"
                            variant="invisible"
                            loading={pending}
                            onClick={() => void act("retries")}
                        >
                            重试任务
                        </Button>
                    </div>
                )
                : null}
        </div>
    );
}
