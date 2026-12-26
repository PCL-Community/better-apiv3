"use client";

import { EmptyState } from "@/components/admin/empty-state";
import { FileDropzone } from "@/components/admin/file-dropzone";
import { useFlash } from "@/components/admin/flash";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto, TargetDto } from "@/modules/projects/schemas";
import {
    CheckIcon,
    CopyIcon,
    DownloadIcon,
    KeyIcon,
    RocketIcon,
    SyncIcon,
} from "@primer/octicons-react";
import {
    Banner,
    Button,
    CounterLabel,
    Dialog,
    FormControl,
    IconButton,
    Label,
    Select,
    Text,
} from "@primer/react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";

type Preparation = {
    id: string;
    releaseId: string | null;
    channelId: string;
    kind: "release" | "pause";
    state: "processing" | "awaiting_signature" | "ready" | "failed" | "stale" | "deployed";
    deploymentId: string;
    deploymentSequence: number;
    targetCount: number;
    readyCount: number;
    errorCode: string | null;
    errorMessage: string | null;
    createdAt: string;
};

type Publication = {
    id: string;
    channelId: string;
    targetId: string;
    releaseId: string | null;
    preparationId: string;
    deploymentId: string | null;
    kind: "release" | "pause" | "renewal";
    publicationSequence: number;
    objectKey: string;
    sha256: string;
    signaturePolicy: {
        required?: Array<{ scheme: "ml-dsa-87" | "rsa-4096"; keyId: string }>;
    };
    expiresAt: string;
    state: "draft" | "awaiting_signature" | "verified" | "rejected" | "superseded";
    source: "prepared" | "pause" | "renewal";
    verifiedAt: string | null;
    publishedAt: string | null;
    createdAt: string;
};

export type PublishingSummary = {
    loaded: boolean;
    preparationCount: number;
    hasReadyOrDeployed: boolean;
    deployedCount: number;
    awaitingSignatureCount: number;
};

export function PublishingPanel(
    {
        organizationId,
        projectId,
        releaseId,
        channels,
        targets,
        missingTargets,
        canManage,
        onSummaryChange,
    }: {
        organizationId: string;
        projectId: string;
        releaseId: string;
        channels: ChannelDto[];
        targets: TargetDto[];
        missingTargets: TargetDto[];
        canManage: boolean;
        onSummaryChange?: (summary: PublishingSummary) => void;
    },
) {
    const t = useTranslations("Releases");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const { showFlash } = useFlash();
    const [preparations, setPreparations] = useState<Preparation[]>([]);
    const [publications, setPublications] = useState<Record<string, Publication[]>>({});
    const [channelId, setChannelId] = useState(channels[0]?.id ?? "");
    const [loaded, setLoaded] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const activeLoad = useRef<AbortController | null>(null);
    const [loadFailure, setLoadFailure] = useState<string | null>(null);
    const [signing, setSigning] = useState<Publication | null>(null);

    const preparationLabels: Record<Preparation["state"], string> = {
        processing: t("prepStateProcessing"),
        awaiting_signature: t("prepStateAwaitingSignature"),
        ready: t("prepStateReady"),
        failed: t("prepStateFailed"),
        stale: t("prepStateStale"),
        deployed: t("prepStateDeployed"),
    };

    const publicationLabels: Record<Publication["state"], string> = {
        draft: t("pubStateDraft"),
        awaiting_signature: t("pubStateAwaitingSignature"),
        verified: t("pubStateVerified"),
        rejected: t("pubStateRejected"),
        superseded: t("pubStateSuperseded"),
    };

    const base = `/api/v3/organizations/${organizationId}/projects/${projectId}`;

    useEffect(() => {
        onSummaryChange?.({
            loaded,
            preparationCount: preparations.length,
            hasReadyOrDeployed: preparations.some(
                (item) => item.state === "ready" || item.state === "deployed",
            ),
            deployedCount: preparations.filter((item) => item.state === "deployed").length,
            awaitingSignatureCount: preparations.filter(
                (item) => item.state === "awaiting_signature",
            ).length,
        });
    }, [loaded, onSummaryChange, preparations]);

    const load = useCallback(async () => {
        activeLoad.current?.abort();
        const controller = new AbortController();
        activeLoad.current = controller;
        const { signal } = controller;
        try {
            const result = await apiFetch<{ items: Preparation[] }>(
                `${base}/releases/${releaseId}/preparations`, { signal },
            );
            const next: Record<string, Publication[]> = {};
            const queue = result.items.values();

            async function loadPublications() {
                for (const preparation of queue) {
                    signal.throwIfAborted();
                    const pubs = await apiFetch<{ items: Publication[] }>(
                        `${base}/preparations/${preparation.id}/publications`, { signal },
                    );
                    next[preparation.id] = pubs.items;
                }
            }

            await Promise.all(Array.from(
                { length: Math.min(4, result.items.length) },
                loadPublications,
            ));
            signal.throwIfAborted();
            setPreparations(result.items);
            setPublications(next);
            setLoadFailure(null);
            setLoaded(true);
        } catch (loadError) {
            if (!signal.aborted) {
                controller.abort();
                setLoadFailure(localizeApiError(loadError, tApiErrors, t("loadPublishingFailed")));
                setLoaded(true);
            }
        } finally {
            if (activeLoad.current === controller) {
                activeLoad.current = null;
            }
        }
    }, [base, releaseId, t, tApiErrors]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            void load();
        }, 0);
        return () => {
            activeLoad.current?.abort();
            window.clearTimeout(timer);
        };
    }, [load]);

    useEffect(() => {
        if (!preparations.some((preparation) => preparation.state === "processing")) {
            return;
        }
        const timer = window.setInterval(() => {
            if (!activeLoad.current) {
                void load();
            }
        }, 2_000);
        return () => window.clearInterval(timer);
    }, [load, preparations]);

    async function prepare() {
        if (!channelId || busy) {
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await apiFetch(`${base}/releases/${releaseId}/preparations`, {
                method: "POST",
                body: JSON.stringify({ channelId }),
            });
            showFlash(t("preparedFlash"), "success");
            await load();
        } catch (prepareError) {
            setError(localizeApiError(prepareError, tApiErrors, t("prepareFailed")));
        } finally {
            setBusy(false);
        }
    }

    async function renew(publication: Publication) {
        if (busy) {
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await apiFetch(`${base}/publications/${publication.id}/renewals`, {
                method: "POST",
            });
            showFlash(t("renewedFlash"), "success");
            await load();
        } catch (renewError) {
            setError(localizeApiError(renewError, tApiErrors, t("renewFailed")));
        } finally {
            setBusy(false);
        }
    }

    async function deploy(preparation: Preparation) {
        if (busy) {
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await apiFetch(`${base}/channels/${preparation.channelId}/deployments`, {
                method: "POST",
                body: JSON.stringify({ releaseId, preparationId: preparation.id }),
            });
            showFlash(t("deployedFlash"), "success");
            await load();
        } catch (deployError) {
            setError(localizeApiError(deployError, tApiErrors, t("deployFailed")));
        } finally {
            setBusy(false);
        }
    }

    function targetLabel(targetId: string) {
        const target = targets.find((item) => item.id === targetId);
        return target
            ? `${target.platform} / ${target.arch} / ${target.packageFormat}`
            : targetId.slice(0, 8);
    }

    return (
        <section className="gh-box" id="release-publishing">
            <div className="gh-box-header">
                <span className="gh-box-title">
                    <RocketIcon size={16}/>
                    <span>{t("publishingTitle")}</span>
                    <CounterLabel>{preparations.length}</CounterLabel>
                </span>
                <Button
                    size="small"
                    variant="invisible"
                    leadingVisual={SyncIcon}
                    onClick={() => void load()}
                    disabled={busy}
                >
                    {t("refreshStatus")}
                </Button>
            </div>

            {canManage
                ? (
                    <div className="gh-release-publish-bar">
                        <div style={{
                            alignItems: "center",
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 8,
                        }}>
                            <Text size="small" weight="semibold">
                                {t("targetChannelLabel")}
                            </Text>
                            {channels.length > 0
                                ? (
                                    <Select
                                        aria-label={t("channelSelectAriaLabel")}
                                        size="small"
                                        value={channelId}
                                        onChange={(event) => setChannelId(event.target.value)}
                                    >
                                        {channels.map((channel) => (
                                            <Select.Option key={channel.id} value={channel.id}>
                                                {channel.name} ({channel.slug})
                                            </Select.Option>
                                        ))}
                                    </Select>
                                )
                                : (
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        {t("noChannelsHint")}
                                    </Text>
                                )}
                        </div>
                        <Button
                            variant="primary"
                            size="small"
                            leadingVisual={RocketIcon}
                            onClick={() => void prepare()}
                            loading={busy}
                            disabled={!channelId || missingTargets.length > 0}
                        >
                            {t("prepareButton")}
                        </Button>
                    </div>
                )
                : null}

            {(
                error || loadFailure || missingTargets.length > 0
            )
                ? (
                    <div className="gh-box-body"
                         style={{ borderBottom: "1px solid var(--borderColor-muted)" }}>
                        {loadFailure
                            ? <Banner variant="critical" title={loadFailure}
                                      onDismiss={() => setLoadFailure(null)}/>
                            : null}
                        {error
                            ? <Banner variant="critical" title={error}
                                      onDismiss={() => setError(null)}/>
                            : null}
                        {missingTargets.length > 0
                            ? (
                                <Banner
                                    variant="warning"
                                    title={t("missingTargetsTitle", {
                                        count: missingTargets.length,
                                    })}
                                    description={
                                        <span>
                                            {t("missingTargetsDesc", {
                                                targets: missingTargets
                                                    .map((target) => `${target.platform}/${target.arch}/${target.packageFormat}`)
                                                    .join(t("listSeparator")),
                                            })}
                                        </span>
                                    }
                                />
                            )
                            : null}
                    </div>
                )
                : null}

            {preparations.length === 0
                ? (
                    <div className="gh-box-body">
                        <EmptyState
                            variant="plain"
                            icon={RocketIcon}
                            title={t("preparationsEmptyTitle")}
                            description={t("preparationsEmptyDesc")}
                        />
                    </div>
                )
                : (
                    <div>
                        {preparations.map((preparation) => {
                            const pubs = publications[preparation.id] ?? [];
                            const channelObj = channels.find(
                                (channel) => channel.id === preparation.channelId,
                            );
                            return (
                                <div key={preparation.id} className="gh-prep-block">
                                    <div className="gh-prep-header">
                                        <div className="gh-prep-title">
                                            <Text size="small" weight="semibold">
                                                {channelObj?.name ?? preparation.channelId}
                                            </Text>
                                            {channelObj
                                                ? <code className="gh-code">{channelObj.slug}</code>
                                                : null}
                                            <Label
                                                variant={
                                                    preparation.state === "ready"
                                                    || preparation.state === "deployed"
                                                        ? "success"
                                                        : preparation.state === "failed"
                                                          || preparation.state === "stale"
                                                            ? "danger"
                                                            : "attention"
                                                }
                                            >
                                                {preparationLabels[preparation.state]}
                                            </Label>
                                            <Text size="small"
                                                  style={{ color: "var(--fgColor-muted)" }}>
                                                {t("prepMeta", {
                                                    sequence: preparation.deploymentSequence,
                                                    ready: preparation.readyCount,
                                                    total: preparation.targetCount,
                                                    createdAt: formatDateTime(
                                                        preparation.createdAt,
                                                        locale,
                                                    ),
                                                })}
                                            </Text>
                                        </div>
                                        {canManage && preparation.state === "ready"
                                            ? (
                                                <Button
                                                    size="small"
                                                    variant="primary"
                                                    leadingVisual={CheckIcon}
                                                    onClick={() => void deploy(preparation)}
                                                    loading={busy}
                                                >
                                                    {t("deployButton")}
                                                </Button>
                                            )
                                            : null}
                                    </div>
                                    {preparation.errorCode
                                        ? (
                                            <div className="gh-box-body"
                                                 style={{ paddingTop: 12, paddingBottom: 12 }}>
                                                <Banner
                                                    variant="critical"
                                                    title={t("prepFailedTitle", {
                                                        code: preparation.errorCode,
                                                    })}
                                                    description={preparation.errorMessage
                                                                 ?? undefined}
                                                />
                                            </div>
                                        )
                                        : null}
                                    {pubs.length > 0
                                        ? (
                                            <div>
                                                {pubs.map((publication) => (
                                                    <div key={publication.id}
                                                         className="gh-pub-row">
                                                        <div style={{
                                                            display: "grid",
                                                            gap: 4,
                                                            minWidth: 0,
                                                        }}>
                                                            <Text size="small" weight="semibold">
                                                                {targetLabel(publication.targetId)}
                                                            </Text>
                                                            <span
                                                                style={{
                                                                    alignItems: "center",
                                                                    display: "inline-flex",
                                                                    flexWrap: "wrap",
                                                                    gap: 6,
                                                                }}
                                                            >
                                                                <code
                                                                    className="gh-code"
                                                                    title={publication.sha256}
                                                                    style={{ fontSize: 11 }}
                                                                >
                                                                    {publication.sha256.slice(
                                                                        0,
                                                                        14,
                                                                    )}…{publication.sha256.slice(-8)}
                                                                </code>
                                                                <IconButton
                                                                    aria-label={t(
                                                                        "copyManifestShaAriaLabel")}
                                                                    title={t("copyFullShaTitle")}
                                                                    icon={CopyIcon}
                                                                    size="small"
                                                                    variant="invisible"
                                                                    onClick={async () => {
                                                                        if (await copyText(
                                                                            publication.sha256)) {
                                                                            showFlash(
                                                                                t("manifestShaCopiedFlash"),
                                                                                "success",
                                                                            );
                                                                        } else {
                                                                            showFlash(
                                                                                tCommon("copyFailed"),
                                                                                "danger",
                                                                            );
                                                                        }
                                                                    }}
                                                                />
                                                                <Text size="small" style={{
                                                                    color: "var(--fgColor-muted)",
                                                                    fontSize: 11,
                                                                }}>
                                                                    {t("expiresAt", {
                                                                        time: formatDateTime(
                                                                            publication.expiresAt,
                                                                            locale,
                                                                        ),
                                                                    })}
                                                                </Text>
                                                            </span>
                                                        </div>
                                                        <div
                                                            style={{
                                                                alignItems: "center",
                                                                display: "flex",
                                                                flexWrap: "wrap",
                                                                gap: 8,
                                                            }}
                                                        >
                                                            <Label
                                                                variant={
                                                                    publication.state === "verified"
                                                                        ? "success"
                                                                        : publication.state
                                                                          === "awaiting_signature"
                                                                            ? "attention"
                                                                            : "secondary"
                                                                }
                                                            >
                                                                {publicationLabels[publication.state]}
                                                            </Label>
                                                            <Button
                                                                as="a"
                                                                href={`${base}/publications/${publication.id}/content`}
                                                                target="_blank"
                                                                size="small"
                                                                leadingVisual={DownloadIcon}
                                                            >
                                                                {t("manifestButton")}
                                                            </Button>
                                                            {canManage && publication.state
                                                             === "awaiting_signature"
                                                                ? (
                                                                    <Button
                                                                        size="small"
                                                                        variant="primary"
                                                                        leadingVisual={KeyIcon}
                                                                        onClick={() => setSigning(
                                                                            publication)}
                                                                    >
                                                                        {t("submitSignatureButton")}
                                                                    </Button>
                                                                )
                                                                : null}
                                                            {canManage && publication.state
                                                             === "verified" && publication.kind
                                                             !== "pause"
                                                                ? (
                                                                    <Button
                                                                        size="small"
                                                                        onClick={() => void renew(
                                                                            publication)}
                                                                    >
                                                                        {t("renewButton")}
                                                                    </Button>
                                                                )
                                                                : null}
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        )
                                        : null}
                                </div>
                            );
                        })}
                    </div>
                )}

            {signing
                ? (
                    <SignatureDialog
                        organizationId={organizationId}
                        projectId={projectId}
                        publication={signing}
                        onClose={() => setSigning(null)}
                        onSaved={() => {
                            setSigning(null);
                            void load();
                        }}
                    />
                )
                : null}
        </section>
    );
}

function SignatureDialog(
    {
        organizationId,
        projectId,
        publication,
        onClose,
        onSaved,
    }: {
        organizationId: string;
        projectId: string;
        publication: Publication;
        onClose: () => void;
        onSaved: () => void;
    },
) {
    const t = useTranslations("Releases");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const { showFlash } = useFlash();
    const required = publication.signaturePolicy.required ?? [];
    const [files, setFiles] = useState<Record<string, File | null>>({});
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit() {
        setPending(true);
        setError(null);
        try {
            const signatures = [];
            for (const requirement of required) {
                const file = files[`${requirement.scheme}:${requirement.keyId}`];
                if (!file) {
                    throw new Error(t("missingSignatureFile", { scheme: requirement.scheme }));
                }
                const bytes = new Uint8Array(await file.arrayBuffer());
                let binary = "";
                for (const byte of bytes) {
                    binary += String.fromCharCode(byte);
                }
                signatures.push({
                    scheme: requirement.scheme,
                    keyId: requirement.keyId,
                    signature: btoa(binary),
                });
            }
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/publications/${publication.id}/signatures`,
                { method: "POST", body: JSON.stringify({ signatures }) },
            );
            showFlash(t("signatureVerifiedFlash"), "success");
            onSaved();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("signatureSubmitFailed")));
        } finally {
            setPending(false);
        }
    }

    return (
        <Dialog
            title={t("signatureDialogTitle")}
            subtitle={t("signatureDialogSubtitle")}
            width="large"
            onClose={onClose}
            footerButtons={[
                { content: tCommon("cancel"), onClick: onClose, disabled: pending },
                {
                    content: t("verifyAndSaveButton"),
                    buttonType: "primary",
                    onClick: () => void submit(),
                    disabled: pending || required.length === 0,
                    loading: pending,
                },
            ]}
        >
            <div className="gh-dialog-stack">
                {error
                    ? <Banner variant="critical" title={error}/>
                    : null}
                <div className="gh-dialog-summary">
                    <div className="gh-dialog-kv">
                        <span className="gh-dialog-kv-label">{t("manifestShaLabel")}</span>
                        <span className="gh-dialog-kv-value">
                            <code className="gh-code">{publication.sha256}</code>
                        </span>
                    </div>
                </div>
                {required.map((requirement) => {
                    const key = `${requirement.scheme}:${requirement.keyId}`;
                    return (
                        <FormControl key={key} disabled={pending}>
                            <FormControl.Label>
                                <span style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 6,
                                }}>
                                    <Label variant="accent">{requirement.scheme}</Label>
                                    <code className="gh-code">{requirement.keyId.slice(
                                        0,
                                        16,
                                    )}…</code>
                                </span>
                            </FormControl.Label>
                            <FileDropzone
                                file={files[key] ?? null}
                                accept=".mldsa,.rsa,.sig,application/octet-stream"
                                disabled={pending}
                                placeholder={t("signatureDropzonePlaceholder", {
                                    scheme: requirement.scheme,
                                })}
                                hint={t("signatureDropzoneHint")}
                                onChange={(file) => {
                                    setFiles((current) => (
                                        { ...current, [key]: file }
                                    ));
                                }}
                            />
                        </FormControl>
                    );
                })}
            </div>
        </Dialog>
    );
}
