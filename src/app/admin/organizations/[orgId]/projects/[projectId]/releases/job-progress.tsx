"use client";

import { useFlash } from "@/components/admin/flash";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import type { JobResponse } from "@/modules/jobs/schemas";
import { Button, Label, Text } from "@primer/react";
import { useTranslations } from "next-intl";
import { useEffect, useEffectEvent, useState } from "react";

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
    const terminal = ["succeeded", "failed", "cancelled"].includes(job.state);
    const notifyTerminal = useEffectEvent(() => onTerminal?.(job));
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
        if (terminal) {
            notifyTerminal();
            return;
        }
        const controller = new AbortController();
        const { signal } = controller;
        let timer: number;
        const source = new EventSource(`${basePath}/events`);
        function accept(next: JobResponse) {
            if (!signal.aborted && next?.id === initialJob.id) {
                setJob((current) => next.revision > current.revision ? next : current);
            }
        }
        async function poll() {
            try {
                accept(await apiFetch<JobResponse>(basePath, { signal }));
            } catch {
                // A transient outage should not stop progress updates.
            }
            if (!signal.aborted) {
                timer = window.setTimeout(poll, 3_000);
            }
        }
        function fallback() {
            window.clearTimeout(timer);
            source.onerror = null;
            source.close();
            if (!signal.aborted) {
                void poll();
            }
        }
        source.addEventListener("snapshot", (event) => {
            window.clearTimeout(timer);
            try {
                accept(JSON.parse(event.data));
            } catch {
                fallback();
                return;
            }
            timer = window.setTimeout(fallback, 60_000);
        });
        source.onerror = fallback;
        timer = window.setTimeout(fallback, 15_000);
        return () => {
            controller.abort();
            source.close();
            window.clearTimeout(timer);
        };
    }, [basePath, initialJob.id, terminal]);

    async function act(action: "cancellations" | "retries") {
        if (pending) {
            return;
        }
        setPending(true);
        try {
            const next = await apiFetch<JobResponse>(`${basePath}/${action}`, { method: "POST" });
            setJob((current) => next.revision > current.revision ? next : current);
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
