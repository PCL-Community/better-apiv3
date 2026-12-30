"use client";

import { syncMirror } from "@/client/mirrors";
import type { MirrorTask, StorageMirrorDto } from "@/client/types";
import { useRouter } from "@/client/navigation";

import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { apiFetch } from "@/lib/api";
import { localizeApiError } from "@/i18n/errors";
import { formatDateTime } from "@/lib/format";

import { SyncIcon } from "@primer/octicons-react";
import { Banner, Button, Dialog, Label, ProgressBar } from "@primer/react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

const statuses = {
    queued: "sync.pending",
    running: "sync.syncing",
    retrying: "sync.retrying",
    cancelled: "sync.cancelled",
    failed: "sync.failed",
    succeeded: "sync.ready",
    uncertain: "uncertain",
} as const;

type Snapshot = Omit<MirrorTask, "digest"> & {
    revision: number;
    history: {
        generation: number;
        startedAt: string;
        outcome: MirrorTask["state"] | null;
        error: string | null;
    }[];
};

function TaskDialog({
    job,
    base,
    canEdit,
    done,
}: {
    job: MirrorTask;
    base: string;
    canEdit: boolean;
    done: () => void;
}) {
    const t = useTranslations("Mirrors");
    const common = useTranslations("Common");
    const locale = useLocale();

    const [state, setState] = useState<Snapshot>();
    const [lost, setLost] = useState(false);
    const [error, setError] = useState("");
    const [pending, setPending] = useState(false);
    const [revision, connect] = useState(0);

    const errors = useTranslations("ApiErrors");
    const url = `${base}/jobs/${job.id}`;

    useEffect(() => {
        const source = new EventSource(`${url}/events`);

        source.onmessage = (e) => {
            const data: Snapshot = JSON.parse(e.data);
            setLost(false);
            setState((prev) => (!prev || data.revision > prev.revision ? data : prev));

            if (!["queued", "retrying", "running"].includes(data.state)) {
                source.close();
            }
        };

        source.onerror = () => setLost(true);

        return () => source.close();
    }, [url, revision]);

    async function change(action: "cancel" | "retry") {
        setPending(true);
        setError("");

        try {
            const next = await apiFetch<Snapshot>(`${url}/${action}`, { method: "POST" });
            setState((prev) => (prev && prev.revision > next.revision ? prev : next));
            connect((n) => n + 1);
        } catch (e) {
            setError(localizeApiError(e, errors, t("failed")));
        } finally {
            setPending(false);
        }
    }

    const current = state ?? job;
    const active = ["queued", "retrying", "running"].includes(current.state);

    return (
        <Dialog
            title={t("view")}
            onClose={done}
            width="medium"
            footerButtons={[{ content: common("close"), onClick: done }]}
        >
            <div className="gh-dialog-stack">
                {lost && (
                    <Banner
                        title={t("connectionLost")}
                        variant="warning"
                        secondaryAction={
                            <Button onClick={() => connect((n) => n + 1)}>{common("retry")}</Button>
                        }
                    />
                )}
                {error && (
                    <Banner
                        title={error}
                        variant="critical"
                    />
                )}
                <code style={{ overflowWrap: "anywhere" }}>{job.digest}</code>
                <div className="gh-meta-strip">
                    <Label>{t(statuses[current.state])}</Label>
                    {active && <span>{current.progress}%</span>}
                    {current.error && <code>{current.error}</code>}
                </div>
                {active && <ProgressBar progress={current.progress} />}
                {state?.history.map((h) => (
                    <div
                        className="gh-meta-strip"
                        key={h.generation}
                    >
                        <span>{t("attempt", { n: h.generation })}</span>
                        <span>{formatDateTime(h.startedAt, locale)}</span>
                        {h.outcome && <span>{t(statuses[h.outcome])}</span>}
                        {h.error && <code>{h.error}</code>}
                    </div>
                ))}
                {canEdit && (active || ["failed", "cancelled"].includes(current.state)) && (
                    <div>
                        <Button
                            disabled={pending}
                            onClick={() => void change(active ? "cancel" : "retry")}
                        >
                            {active ? t("cancel") : t("retry")}
                        </Button>
                    </div>
                )}
            </div>
        </Dialog>
    );
}

export function MirrorHistory({
    mirror,
    projectId,
    canManage,
    onClose,
}: {
    mirror: StorageMirrorDto;
    projectId: string;
    canManage: boolean;
    onClose: () => void;
}) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const t = useTranslations("Mirrors");
    const common = useTranslations("Common");
    const errors = useTranslations("ApiErrors");
    const locale = useLocale();

    const [selected, select] = useState<MirrorTask>();
    const [confirm, setConfirm] = useState(false);
    const [pending, setPending] = useState(false);

    const canEdit = canManage && mirror.enabled;

    async function resync() {
        if (pending) {
            return;
        }

        setPending(true);
        setConfirm(false);

        try {
            const result = await syncMirror(projectId, mirror);

            if (!result.jobs.length) {
                showFlash(t("emptySync"));
            }

            router.refresh();
        } catch (e) {
            showFlash(localizeApiError(e, errors, t("updateFailed")), "danger");
        } finally {
            setPending(false);
        }
    }

    if (selected) {
        return (
            <TaskDialog
                job={selected}
                canEdit={canEdit}
                base={`/control/projects/${projectId}`}
                done={() => {
                    select(undefined);
                    router.refresh();
                }}
            />
        );
    }

    if (confirm) {
        return (
            <ConfirmDialog
                title={t("resync")}
                confirmButtonType="primary"
                onConfirm={() => void resync()}
                onCancel={() => setConfirm(false)}
            >
                <strong>{mirror.name}</strong>
                <div style={{ overflowWrap: "anywhere" }}>{mirror.publicBaseUrl}</div>
            </ConfirmDialog>
        );
    }

    return (
        <Dialog
            title={mirror.name}
            subtitle={t("jobs")}
            width="large"
            onClose={onClose}
            footerButtons={[{ content: common("close"), onClick: onClose }]}
        >
            <div className="gh-dialog-stack">
                <div className="gh-section-header">
                    <span>{t("downloaded", { ready: mirror.ready, total: mirror.total })}</span>
                    {canEdit && (
                        <Button
                            leadingVisual={SyncIcon}
                            loading={pending}
                            onClick={() => setConfirm(true)}
                        >
                            {t("resync")}
                        </Button>
                    )}
                </div>

                <div className="gh-box gh-box-list">
                    {mirror.tasks.length === 0 && (
                        <div className="gh-box-body gh-muted">{t("emptySync")}</div>
                    )}
                    {mirror.tasks.map((job) => (
                        <div
                            key={job.id}
                            className="gh-box-row gh-list-row"
                        >
                            <div className="gh-row-content">
                                <code title={job.digest}>{job.digest.slice(0, 12)}</code>
                                <span className="gh-muted">
                                    {formatDateTime(job.updatedAt, locale)}
                                </span>
                            </div>
                            <div className="gh-row-actions">
                                <Label>{t(statuses[job.state])}</Label>
                                <Button
                                    size="small"
                                    onClick={() => select(job)}
                                >
                                    {t("view")}
                                </Button>
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </Dialog>
    );
}
