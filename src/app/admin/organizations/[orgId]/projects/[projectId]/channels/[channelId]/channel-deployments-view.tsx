"use client";

import { EmptyState } from "@/components/admin/empty-state";
import { FileDropzone } from "@/components/admin/file-dropzone";
import { useFlash } from "@/components/admin/flash";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto } from "@/modules/projects/schemas";
import type { DeploymentDto } from "@/modules/publishing/schemas";
import { GitBranchIcon, HistoryIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    CounterLabel,
    Dialog,
    FormControl,
    Label,
    SegmentedControl,
    Select,
    Text,
    TextInput,
} from "@primer/react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type PausePublication = {
    id: string;
    sha256: string;
    state: string;
    signaturePolicy: {
        required?: Array<{ scheme: "ml-dsa-87" | "rsa-4096"; keyId: string }>;
    };
};

export function ChannelDeploymentsView(
    {
        organizationId,
        projectId,
        channel,
        deployments,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        channel: ChannelDto;
        deployments: DeploymentDto[];
        canManage: boolean;
    },
) {
    const t = useTranslations("Channels");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const router = useRouter();
    const { showFlash } = useFlash();
    const [withdrawing, setWithdrawing] = useState<DeploymentDto | null>(null);
    const [replacementId, setReplacementId] = useState("");
    const [reason, setReason] = useState("");
    const [mode, setMode] = useState<"replace" | "pause">("replace");
    const [pausePreparation, setPausePreparation] = useState<{
        id: string;
        state: string;
        readyCount: number;
        targetCount: number;
        errorMessage: string | null;
    } | null>(null);
    const [pausePending, setPausePending] = useState(false);
    const [pauseSigningOpen, setPauseSigningOpen] = useState(false);
    const [pausePublications, setPausePublications] = useState<PausePublication[]>([]);
    const [pauseFiles, setPauseFiles] = useState<Record<string, File | null>>({});
    const [signPending, setSignPending] = useState(false);
    const [signError, setSignError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const current = deployments.find((deployment) => deployment.id === channel.currentDeploymentId);
    const base = `/api/v3/organizations/${organizationId}/projects/${projectId}`;

    useEffect(() => {
        if (!pausePreparation || [
            "ready",
            "deployed",
            "failed",
            "stale",
            "awaiting_signature",
        ].includes(pausePreparation.state)) {
            return;
        }
        const controller = new AbortController();
        const path = `${base}/preparations/${pausePreparation.id}`;
        let timer: number;

        async function poll() {
            try {
                const next = await apiFetch<NonNullable<typeof pausePreparation>>(path, {
                    signal: controller.signal,
                });
                if (!controller.signal.aborted) {
                    setPausePreparation(next);
                }
            } catch {
                if (!controller.signal.aborted) {
                    timer = window.setTimeout(poll, 3_000);
                }
            }
        }

        timer = window.setTimeout(poll, 2_000);
        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [base, pausePreparation]);

    async function preparePause() {
        if (pausePending) {
            return;
        }
        setPausePending(true);
        setError(null);
        try {
            setPausePreparation(
                await apiFetch(`${base}/channels/${channel.id}/pause-preparations`, {
                    method: "POST",
                }),
            );
            showFlash(t("pausePrepCreatedFlash"), "success");
        } catch (pauseError) {
            setError(localizeApiError(pauseError, tApiErrors, t("pausePrepFailed")));
        } finally {
            setPausePending(false);
        }
    }

    async function openPauseSigning() {
        if (!pausePreparation) {
            return;
        }
        setSignError(null);
        try {
            const result = await apiFetch<{ items: PausePublication[] }>(
                `${base}/preparations/${pausePreparation.id}/publications`,
            );
            setPausePublications(result.items.filter((publication) => publication.state
                                                                      === "awaiting_signature"));
            setPauseFiles({});
            setPauseSigningOpen(true);
        } catch (loadError) {
            setError(localizeApiError(loadError, tApiErrors, t("pauseLoadFailed")));
        }
    }

    async function submitPauseSignatures() {
        if (signPending) {
            return;
        }
        setSignPending(true);
        setSignError(null);
        try {
            for (const publication of pausePublications) {
                const signatures = [];
                for (const requirement of publication.signaturePolicy.required ?? []) {
                    const file = pauseFiles[`${publication.id}:${requirement.scheme}:${requirement.keyId}`];
                    if (!file) {
                        throw new Error(t("missingSigFileError", { scheme: requirement.scheme }));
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
                await apiFetch(`${base}/publications/${publication.id}/signatures`, {
                    method: "POST",
                    body: JSON.stringify({ signatures }),
                });
            }
            const refreshed = await apiFetch<{
                id: string;
                state: string;
                readyCount: number;
                targetCount: number;
                errorMessage: string | null;
            }>(`${base}/preparations/${pausePreparation!.id}`);
            setPausePreparation(refreshed);
            setPauseSigningOpen(false);
            showFlash(t("pauseSigVerifiedFlash"), "success");
        } catch (submitError) {
            setSignError(localizeApiError(submitError, tApiErrors, t("pauseSigSubmitFailed")));
        } finally {
            setSignPending(false);
        }
    }

    async function withdraw() {
        if (!withdrawing || pending) {
            return;
        }
        if (mode === "replace" && !replacementId) {
            return;
        }
        if (mode === "pause" && pausePreparation?.state !== "ready") {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `${base}/deployments/${withdrawing.id}/withdrawals`,
                {
                    method: "POST",
                    body: JSON.stringify(
                        mode === "pause"
                            ? { pausePreparationId: pausePreparation!.id, reason }
                            : { replacementDeploymentId: replacementId, reason },
                    ),
                },
            );
            showFlash(t("withdrawnFlash"), "success");
            setWithdrawing(null);
            setReplacementId("");
            setReason("");
            router.refresh();
        } catch (withdrawError) {
            setError(localizeApiError(withdrawError, tApiErrors, t("withdrawFailed")));
        } finally {
            setPending(false);
        }
    }

    return (
        <div style={{ display: "grid", gap: 16 }}>
            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <GitBranchIcon size={16}/>
                        <span>{t("currentDeployment")}</span>
                        {current
                            ? <Label variant="success">{t(
                                "sequenceLabel",
                                { sequence: current.sequence },
                            )}</Label>
                            : <Label variant="secondary">{t("notDeployed")}</Label>}
                    </span>
                    {current && canManage
                        ? (
                            <div style={{ display: "inline-flex", flexWrap: "wrap", gap: 8 }}>
                                {deployments.length > 1
                                    ? (
                                        <Button
                                            size="small"
                                            variant="danger"
                                            onClick={() => {
                                                setError(null);
                                                setMode("replace");
                                                setWithdrawing(current);
                                            }}
                                        >
                                            {t("withdrawAndReplace")}
                                        </Button>
                                    )
                                    : null}
                                {pausePreparation?.state === "ready"
                                    ? (
                                        <Button
                                            size="small"
                                            variant="danger"
                                            onClick={() => {
                                                setError(null);
                                                setMode("pause");
                                                setWithdrawing(current);
                                            }}
                                        >
                                            {t("pauseChannel")}
                                        </Button>
                                    )
                                    : pausePreparation?.state === "awaiting_signature"
                                        ? (
                                            <Button
                                                size="small"
                                                onClick={() => void openPauseSigning()}
                                            >
                                                {t("submitPauseSignature")}
                                            </Button>
                                        )
                                        : (
                                            <Button
                                                size="small"
                                                onClick={() => void preparePause()}
                                                loading={pausePending}
                                                disabled={pausePending
                                                          || pausePreparation?.state
                                                          === "processing"}
                                            >
                                                {pausePreparation?.state === "processing"
                                                    ? t("preparingPauseProgress", {
                                                        ready: pausePreparation.readyCount,
                                                        total: pausePreparation.targetCount,
                                                    })
                                                    : t("preparePauseManifest")}
                                            </Button>
                                        )}
                            </div>
                        )
                        : null}
                </div>
                <div className="gh-box-body">
                    {current
                        ? (
                            <div className="gh-meta-strip">
                                <span>
                                    {t("releasePrefix")}{" "}
                                    {current.releaseId
                                        ? <code className="gh-code">{current.releaseId}</code>
                                        : t("pausedLabel")}
                                </span>
                                <span>{t(
                                    "deployedAt",
                                    { time: formatDateTime(current.createdAt, locale) },
                                )}</span>
                            </div>
                        )
                        : (
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                {t("noDeploymentInChannel")}
                            </Text>
                        )}
                </div>
            </section>

            {deployments.length === 0
                ? (
                    <EmptyState
                        title={t("emptyDeploymentsTitle")}
                        description={t("emptyDeploymentsDesc")}
                    />
                )
                : (
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <HistoryIcon size={16}/>
                                <span>{t("deploymentHistory")}</span>
                                <CounterLabel>{deployments.length}</CounterLabel>
                            </span>
                        </div>
                        <div className="gh-box-list">
                            {deployments.map((deployment) => (
                                <div key={deployment.id} className="gh-box-row">
                                    <span style={{
                                        display: "inline-flex",
                                        alignItems: "center",
                                        flexWrap: "wrap",
                                        gap: 8,
                                    }}>
                                        <Label
                                            variant="secondary">{t(
                                            "sequenceLabel",
                                            { sequence: deployment.sequence },
                                        )}</Label>
                                        <Text size="small">
                                            {deployment.kind === "pause"
                                                ? t("pauseManifest")
                                                : (
                                                    <span>
                                                        {t("releasePrefix")}{" "}
                                                        <code className="gh-code">
                                                            {deployment.releaseId}
                                                        </code>
                                                    </span>
                                                )}
                                        </Text>
                                        {deployment.id === channel.currentDeploymentId
                                            ? <Label variant="success">{t("currentBadge")}</Label>
                                            : null}
                                    </span>
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        {formatDateTime(deployment.createdAt, locale)}
                                    </Text>
                                </div>
                            ))}
                        </div>
                    </section>
                )}

            {withdrawing
                ? (
                    <Dialog
                        title={t("withdrawDialogTitle")}
                        subtitle={t("withdrawDialogSubtitle")}
                        width="large"
                        onClose={() => {
                            if (!pending) {
                                setWithdrawing(null);
                                setError(null);
                            }
                        }}
                        footerButtons={[
                            {
                                content: tCommon("cancel"),
                                onClick: () => {
                                    setWithdrawing(null);
                                    setError(null);
                                },
                                disabled: pending,
                            },
                            {
                                content: mode === "pause"
                                    ? t("pauseChannel")
                                    : t("withdrawAndReplace"),
                                buttonType: "danger",
                                onClick: () => void withdraw(),
                                disabled:
                                    pending ||
                                    (
                                        mode === "replace" && !replacementId
                                    ) ||
                                    (
                                        mode === "pause" && pausePreparation?.state !== "ready"
                                    ),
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
                                    <span
                                        className="gh-dialog-kv-label">{t("targetChannelLabel")}</span>
                                    <span className="gh-dialog-kv-value">
                                        {channel.name} (<code
                                        className="gh-code">{channel.slug}</code>)
                                    </span>
                                </div>
                                <div className="gh-dialog-kv">
                                    <span
                                        className="gh-dialog-kv-label">{t("deploymentToWithdraw")}</span>
                                    <span className="gh-dialog-kv-value">
                                        {t("sequenceHashLabel", { sequence: withdrawing.sequence })}
                                    </span>
                                </div>
                            </div>
                            <FormControl disabled={pending}>
                                <FormControl.Label>{t("withdrawModeLabel")}</FormControl.Label>
                                <SegmentedControl
                                    aria-label={t("withdrawModeLabel")}
                                    fullWidth
                                    onChange={(index) => {
                                        if (pending) {
                                            return;
                                        }
                                        if (index === 0) {
                                            setMode("replace");
                                        } else if (pausePreparation?.state === "ready") {
                                            setMode("pause");
                                        }
                                    }}
                                >
                                    <SegmentedControl.Button selected={mode === "replace"}>
                                        {t("modeReplace")}
                                    </SegmentedControl.Button>
                                    <SegmentedControl.Button
                                        selected={mode === "pause"}
                                        disabled={pausePreparation?.state !== "ready"}
                                    >
                                        {t("modePauseSigned")}
                                    </SegmentedControl.Button>
                                </SegmentedControl>
                                <FormControl.Caption>
                                    {pausePreparation?.state === "ready"
                                        ? t("pauseReadyCaption")
                                        : t("pauseNotReadyCaption")}
                                </FormControl.Caption>
                            </FormControl>
                            {mode === "replace"
                                ? (
                                    <FormControl disabled={pending}>
                                        <FormControl.Label>{t("replacementDeploymentLabel")}</FormControl.Label>
                                        <Select
                                            block
                                            value={replacementId}
                                            onChange={(event) => setReplacementId(event.target.value)}
                                        >
                                            <Select.Option value="">{t(
                                                "selectReplacementPlaceholder")}</Select.Option>
                                            {deployments
                                                .filter((deployment) => deployment.id
                                                                        !== withdrawing.id)
                                                .map((deployment) => (
                                                    <Select.Option
                                                        key={deployment.id}
                                                        value={deployment.id}
                                                    >
                                                        {t(
                                                            "sequenceHashLabel",
                                                            { sequence: deployment.sequence },
                                                        )} ·{" "}
                                                        {deployment.kind === "pause"
                                                            ? t("pausedState")
                                                            : deployment.releaseId}
                                                    </Select.Option>
                                                ))}
                                        </Select>
                                    </FormControl>
                                )
                                : (
                                    <Banner
                                        variant="warning"
                                        title={t("pauseReadyBannerTitle")}
                                        description={t("pauseReadyBannerDesc")}
                                    />
                                )}
                            <FormControl disabled={pending}>
                                <FormControl.Label>{t("withdrawReasonLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    value={reason}
                                    onChange={(event) => setReason(event.target.value)}
                                    placeholder={t("withdrawReasonPlaceholder")}
                                />
                                <FormControl.Caption>
                                    {t("withdrawReasonCaption")}
                                </FormControl.Caption>
                            </FormControl>
                        </div>
                    </Dialog>
                )
                : null}

            {pauseSigningOpen
                ? (
                    <Dialog
                        title={t("pauseSigningTitle")}
                        subtitle={t("pauseSigningSubtitle")}
                        width="large"
                        onClose={() => {
                            if (!signPending) {
                                setPauseSigningOpen(false);
                                setSignError(null);
                            }
                        }}
                        footerButtons={[
                            {
                                content: tCommon("cancel"),
                                onClick: () => {
                                    setPauseSigningOpen(false);
                                    setSignError(null);
                                },
                                disabled: signPending,
                            },
                            {
                                content: t("verifyAndSave"),
                                buttonType: "primary",
                                onClick: () => void submitPauseSignatures(),
                                disabled: signPending || pausePublications.length === 0,
                                loading: signPending,
                            },
                        ]}
                    >
                        <div className="gh-dialog-stack">
                            {signError
                                ? <Banner variant="critical" title={signError}/>
                                : null}
                            {pausePublications.length === 0
                                ? (
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        {t("noPendingPauseManifests")}
                                    </Text>
                                )
                                : null}
                            {pausePublications.map((publication) => (
                                <section key={publication.id} className="gh-box">
                                    <div className="gh-box-header">
                                        <span className="gh-box-title">{t("pauseManifest")}</span>
                                        <code className="gh-code">
                                            {publication.sha256.slice(0, 16)}…
                                        </code>
                                    </div>
                                    <div className="gh-box-body"
                                         style={{ display: "grid", gap: 12 }}>
                                        {(
                                            publication.signaturePolicy.required ?? []
                                        ).map((requirement) => {
                                            const fileKey = `${publication.id}:${requirement.scheme}:${requirement.keyId}`;
                                            return (
                                                <FormControl key={fileKey} disabled={signPending}>
                                                    <FormControl.Label>
                                                        <span style={{
                                                            display: "inline-flex",
                                                            alignItems: "center",
                                                            gap: 6,
                                                        }}>
                                                            <Label
                                                                variant="accent">{requirement.scheme}</Label>
                                                            <code className="gh-code">
                                                                {requirement.keyId.slice(0, 16)}…
                                                            </code>
                                                        </span>
                                                    </FormControl.Label>
                                                    <FileDropzone
                                                        file={pauseFiles[fileKey] ?? null}
                                                        accept=".mldsa,.rsa,.sig,application/octet-stream"
                                                        disabled={signPending}
                                                        placeholder={t(
                                                            "selectSigFilePlaceholder",
                                                            { scheme: requirement.scheme },
                                                        )}
                                                        hint={t("sigFileHint")}
                                                        onChange={(file) => {
                                                            setPauseFiles((current) => (
                                                                {
                                                                    ...current,
                                                                    [fileKey]: file,
                                                                }
                                                            ));
                                                        }}
                                                    />
                                                </FormControl>
                                            );
                                        })}
                                    </div>
                                </section>
                            ))}
                        </div>
                    </Dialog>
                )
                : null}
        </div>
    );
}
