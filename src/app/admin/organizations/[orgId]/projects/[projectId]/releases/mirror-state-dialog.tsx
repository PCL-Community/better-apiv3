"use client";

import { EmptyState } from "@/components/admin/empty-state";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import type { ArtifactMirrorStateDto } from "@/modules/releases/schemas";
import { ServerIcon, SyncIcon } from "@primer/octicons-react";
import { Banner, Button, Dialog, Label, Spinner, Text } from "@primer/react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

type MirrorState = ArtifactMirrorStateDto;

export function MirrorStateDialog(
    {
        organizationId,
        projectId,
        releaseId,
        artifactId,
        onClose,
    }: {
        organizationId: string;
        projectId: string;
        releaseId: string;
        artifactId: string;
        onClose: () => void;
    },
) {
    const t = useTranslations("Releases");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const [items, setItems] = useState<MirrorState[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [reload, setReload] = useState(0);
    const [resyncing, setResyncing] = useState<string | null>(null);

    const stateLabels: Record<string, string> = {
        pending: t("mirrorStatePending"),
        syncing: t("mirrorStateSyncing"),
        ready: t("mirrorStateReady"),
        failed: t("mirrorStateFailed"),
    };

    useEffect(() => {
        void apiFetch<{ items: MirrorState[] }>(
            `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${releaseId}/artifacts/${artifactId}/mirrors`,
        )
            .then((result) => setItems(result.items))
            .catch((loadError) =>
                setError(localizeApiError(loadError, tApiErrors, t("mirrorLoadFailed"))),
            );
    }, [artifactId, organizationId, projectId, releaseId, reload, t, tApiErrors]);

    async function resync(mirrorId: string) {
        setResyncing(mirrorId);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${releaseId}/artifacts/${artifactId}/mirrors/${mirrorId}/resync`,
                { method: "POST" },
            );
            setReload((value) => value + 1);
        } catch (resyncError) {
            setError(localizeApiError(resyncError, tApiErrors, t("mirrorResyncFailed")));
        } finally {
            setResyncing(null);
        }
    }

    return (
        <Dialog
            title={t("mirrorDialogTitle")}
            subtitle={t("mirrorDialogSubtitle")}
            width="large"
            onClose={onClose}
            footerButtons={[{ content: tCommon("close"), onClick: onClose }]}
        >
            <div className="gh-dialog-stack">
                {error
                    ? <Banner variant="critical" title={error}/>
                    : null}
                {items === null && !error
                    ? (
                        <div style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 10,
                            padding: "24px 0",
                        }}>
                            <Spinner size="small"/>
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                {t("mirrorLoading")}
                            </Text>
                        </div>
                    )
                    : null}
                {items?.length === 0
                    ? (
                        <EmptyState
                            variant="plain"
                            icon={ServerIcon}
                            title={t("mirrorEmptyTitle")}
                            description={t("mirrorEmptyDesc")}
                        />
                    )
                    : null}
                {items && items.length > 0
                    ? (
                        <section className="gh-box">
                            <div className="gh-box-list">
                                {items.map((item) => (
                                    <div key={item.mirrorId} className="gh-box-row">
                                        <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                                            <div style={{
                                                display: "flex",
                                                alignItems: "center",
                                                gap: 6,
                                                flexWrap: "wrap",
                                            }}>
                                                <Text weight="semibold">{item.name}</Text>
                                                <Label>{item.kind.toUpperCase()}</Label>
                                                {item.required
                                                    ? <Label variant="accent">{t(
                                                        "mirrorRequiredBadge")}</Label>
                                                    : null}
                                            </div>
                                            {item.errorCode
                                                ? (
                                                    <Text size="small"
                                                          style={{ color: "var(--fgColor-danger)" }}>
                                                        {t.rich("mirrorErrorCode", {
                                                            code: item.errorCode,
                                                            codeTag: (chunks) => (
                                                                <code
                                                                    className="gh-code">{chunks}</code>
                                                            ),
                                                        })}
                                                    </Text>
                                                )
                                                : null}
                                        </div>
                                        <span style={{
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 6,
                                            flexShrink: 0,
                                        }}>
                                            <Label
                                                variant={
                                                    item.state === "ready"
                                                        ? "success"
                                                        : item.state === "failed"
                                                            ? "danger"
                                                            : item.state === "syncing"
                                                                ? "attention"
                                                                : "secondary"
                                                }
                                            >
                                                {stateLabels[item.state] ?? item.state}
                                            </Label>
                                            {item.state === "failed" || item.state === "pending"
                                                ? (
                                                    <Button
                                                        size="small"
                                                        leadingVisual={SyncIcon}
                                                        loading={resyncing === item.mirrorId}
                                                        onClick={() => void resync(item.mirrorId)}
                                                    >
                                                        {t("mirrorResyncButton")}
                                                    </Button>
                                                )
                                                : null}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </section>
                    )
                    : null}
            </div>
        </Dialog>
    );
}
