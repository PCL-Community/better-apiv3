"use client";

import { useFlash } from "@/components/admin/flash";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import type { JobResponse } from "@/modules/jobs/schemas";
import { Button, Label, Text } from "@primer/react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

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
    const t = useTranslations("Releases");
    const tApiErrors = useTranslations("ApiErrors");
    const { showFlash } = useFlash();
    const [job, setJob] = useState(initialJob);
    const [pending, setPending] = useState(false);
    const [reconnectKey, setReconnectKey] = useState(0);
    const terminalRef = useRef(
        ["succeeded", "failed", "cancelled"].includes(initialJob.state),
    );
    const basePath = `/api/v3/organizations/${organizationId}/projects/${projectId}/jobs/${initialJob.id}`;

    const stateLabels: Record<string, string> = {
        queued: t("jobStateQueued"),
        running: t("jobStateRunning"),
        succeeded: t("jobStateSucceeded"),
        failed: t("jobStateFailed"),
        cancelled: t("jobStateCancelled"),
    };

    const stageLabels: Record<string, string> = {
        reading_format: t("jobStageReadingFormat"),
        hashing: t("jobStageHashing"),
        promoting: t("jobStagePromoting"),
        downloading: t("jobStageDownloading"),
        applying_patch: t("jobStageApplyingPatch"),
        done: t("jobStageDone"),
    };

    useEffect(() => {
        if (terminalRef.current) {
            return;
        }
        const source = new EventSource(`${basePath}/events`);
        const handleSnapshot = (event: MessageEvent) => {
            let next: JobResponse;
            try {
                next = JSON.parse(event.data) as JobResponse;
            } catch {
                return;
            }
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
    }, [basePath, onTerminal, reconnectKey]);

    async function act(action: "cancellations" | "retries") {
        if (pending) {
            return;
        }
        setPending(true);
        try {
            const next = await apiFetch<JobResponse>(`${basePath}/${action}`, { method: "POST" });
            setJob(next);
            if (action === "retries") {
                terminalRef.current = false;
                setReconnectKey((current) => current + 1);
            }
            showFlash(
                action === "cancellations"
                    ? t("jobCancelRequestedFlash")
                    : t("jobRequeuedFlash"),
                "success",
            );
        } catch (error) {
            showFlash(localizeApiError(error, tApiErrors, t("jobActionFailed")), "danger");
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
                    {stateLabels[job.state] ?? job.state}
                </Label>
                <Text size="small">
                    {stageLabels[job.stage ?? ""] ?? job.stage ?? t("jobStageWaiting")}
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
                            {t("jobCancelButton")}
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
                            {t("jobRetryButton")}
                        </Button>
                    </div>
                )
                : null}
        </div>
    );
}
