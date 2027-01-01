import { SyncIcon } from "@primer/octicons-react";
import { Banner, Button, Dialog, Label, ProgressBar } from "@primer/react";
import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { apiFetch } from "@/api/client";
import type { ResultOf } from "@/api/contract";
import { invalidateProject, projectKey, queryClient } from "@/app/query-client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useFlash } from "@/components/flash";
import { useProjectScope } from "@/features/projects/queries";
import { localizeApiError } from "@/i18n/errors";
import { formatDateTime } from "@/lib/format";

import { useMirrorSync, type MirrorTask, type StorageMirrorDto } from "./queries";

const statuses = {
    queued: "sync.pending",
    running: "sync.syncing",
    retrying: "sync.retrying",
    cancelled: "sync.cancelled",
    failed: "sync.failed",
    succeeded: "sync.ready",
    uncertain: "uncertain",
} as const;

type Snapshot = ResultOf<"job">;

function latestJob(previous: Snapshot | undefined, next: Snapshot) {
    return previous && previous.revision > next.revision ? previous : next;
}

function TaskDialog({
    job,

    canEdit,
    done,
}: {
    job: MirrorTask;

    canEdit: boolean;
    done: () => void;
}) {
    const t = useTranslations("Mirrors");
    const common = useTranslations("Common");
    const locale = useLocale();

    const scope = useProjectScope();
    const { data: state } = useQuery<Snapshot>({
        queryKey: [...projectKey(scope), "jobs", job.id],
        queryFn: skipToken,
        gcTime: 0,
    });

    const [lost, setLost] = useState(false);
    const [error, setError] = useState("");

    const [revision, connect] = useState(0);

    const errors = useTranslations("ApiErrors");
    const { orgId, projectId } = scope;
    const url = `/control/projects/${projectId}/jobs/${job.id}`;
    const { mutateAsync: edit, isPending: pending } = useMutation({
        mutationFn: (action: "cancel" | "retry") =>
            apiFetch<ResultOf<"changeJob">>(`${url}/${action}`, { method: "POST" }),
        onSuccess: (data) => {
            queryClient.setQueryData<Snapshot>([...projectKey(scope), "jobs", job.id], (prev) =>
                latestJob(prev, data),
            );
        },
    });

    useEffect(() => {
        const source = new EventSource(`${url}/events`);

        source.onmessage = (e) => {
            const data: Snapshot = JSON.parse(e.data);
            setLost(false);
            queryClient.setQueryData<Snapshot>(
                [...projectKey({ orgId, projectId }), "jobs", job.id],
                (prev) => latestJob(prev, data),
            );

            if (!["queued", "retrying", "running"].includes(data.state)) {
                source.close();
            }
        };

        source.onerror = () => setLost(true);

        return () => source.close();
    }, [orgId, projectId, job.id, url, revision]);

    async function change(action: "cancel" | "retry") {
        setError("");

        try {
            await edit(action);
            connect((n) => n + 1);
        } catch (e) {
            setError(localizeApiError(e, errors, t("failed")));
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

    canManage,
    onClose,
}: {
    mirror: StorageMirrorDto;

    canManage: boolean;
    onClose: () => void;
}) {
    const scope = useProjectScope();
    const sync = useMirrorSync();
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
            const result = await sync.mutateAsync(mirror);

            if (!result.jobs.length) {
                showFlash(t("emptySync"));
            }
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

                done={() => {
                    select(undefined);
                    void invalidateProject(scope, "mirrors");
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
