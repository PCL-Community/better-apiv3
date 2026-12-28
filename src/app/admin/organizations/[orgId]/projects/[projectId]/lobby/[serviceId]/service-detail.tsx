"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { LabeledToggle } from "@/components/admin/labeled-toggle";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";
import type { CredentialDto, LobbyServiceDto, PublicLobbyStatusDto } from "@/modules/lobby/schemas";
import { CopyIcon, PlusIcon, TrashIcon } from "@primer/octicons-react";
import { Banner, Button, IconButton, Label, Text } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";

import { HealthLabel, useLobbyRefresh } from "../health";

type PublicServiceStatus = PublicLobbyStatusDto["services"][number];

export function ServiceDetail({
    organizationId,
    projectId,
    service,
    credentials,
    heartbeatUrl,
    status,
    canManage,
    canManageCredentials,
}: {
    organizationId: string;
    projectId: string;
    service: LobbyServiceDto;
    credentials: CredentialDto[];
    heartbeatUrl: string;
    status: PublicServiceStatus | null;
    canManage: boolean;
    canManageCredentials: boolean;
}) {
    useLobbyRefresh();
    const t = useTranslations("Lobby");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const router = useRouter();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [issuedToken, setIssuedToken] = useState<string | null>(null);
    const [revokeTarget, setRevokeTarget] = useState<CredentialDto | null>(null);
    const [pending, setPending] = useState(false);
    const [togglePending, startToggle] = useTransition();
    const [values, setValues] = useOptimistic(service);
    const [error, setError] = useState<string | null>(null);

    function toggle(field: "maintenance" | "critical") {
        if (togglePending) {
            return;
        }
        const next = !service[field];
        startToggle(async () => {
            setValues({ ...service, [field]: next });
            try {
                await apiFetch(
                    `/api/v3/organizations/${organizationId}/projects/${projectId}/lobby/services/${service.id}`,
                    {
                        method: "PATCH",
                        body: JSON.stringify({ [field]: next }),
                    },
                );
                showFlash(
                    field === "maintenance"
                        ? t("maintenanceUpdatedFlash")
                        : t("criticalUpdatedFlash"),
                    "success",
                );
                startToggle(() => router.refresh());
            } catch (submitError) {
                showFlash(localizeApiError(submitError, tApiErrors, t("updateFailed")), "danger");
            }
        });
    }

    async function createCredential() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const created = await apiFetch<CredentialDto & { token: string }>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/lobby/services/${service.id}/credentials`,
                { method: "POST", body: JSON.stringify({}) },
            );
            setIssuedToken(created.token);
            setCreateOpen(false);
            showFlash(t("credentialCreatedFlash"), "success");
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("credentialCreateFailed")));
        } finally {
            setPending(false);
        }
    }

    async function revokeCredential() {
        if (!revokeTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/lobby/services/${service.id}/credentials/${revokeTarget.id}`,
                { method: "DELETE" },
            );
            showFlash(t("credentialRevokedFlash"), "success");
            setRevokeTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("credentialRevokeFailed")));
        } finally {
            setPending(false);
        }
    }

    const columns: Column<CredentialDto>[] = [
        {
            id: "tokenPrefix",
            header: t("colTokenPrefix"),
            rowHeader: true,
            renderCell: (credential) => (
                <code style={{ fontSize: 12 }}>{credential.tokenPrefix}…</code>
            ),
        },
        {
            id: "createdAt",
            header: t("colCreatedAt"),
            renderCell: (credential) => (
                <Text size="small">{formatDateTime(credential.createdAt, locale)}</Text>
            ),
        },
        {
            id: "expiresAt",
            header: t("colExpiresAt"),
            renderCell: (credential) => (
                <Text size="small">
                    {credential.expiresAt
                        ? formatDateTime(credential.expiresAt, locale)
                        : t("neverExpires")}
                </Text>
            ),
        },
        {
            id: "lastUsedAt",
            header: t("colLastUsedAt"),
            renderCell: (credential) => (
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)" }}
                >
                    {formatDateTime(credential.lastUsedAt, locale)}
                </Text>
            ),
        },
        {
            id: "status",
            header: t("colStatus"),
            renderCell: (credential) => (
                <Label variant={credential.revokedAt ? "danger" : "success"}>
                    {credential.revokedAt ? t("statusRevoked") : t("statusActive")}
                </Label>
            ),
        },
    ];

    if (canManageCredentials) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (credential) =>
                credential.revokedAt ? null : (
                    <IconButton
                        aria-label={t("revokeCredentialAriaLabel")}
                        title={t("revokeCredentialAriaLabel")}
                        icon={TrashIcon}
                        variant="invisible"
                        onClick={() => {
                            setError(null);
                            setRevokeTarget(credential);
                        }}
                    />
                ),
        });
    }

    return (
        <div style={{ display: "grid", gap: 16 }}>
            {issuedToken ? (
                <Banner
                    variant="warning"
                    title={t("tokenShownOnceTitle")}
                    description={
                        <span
                            style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 8,
                                flexWrap: "wrap",
                            }}
                        >
                            <code style={{ wordBreak: "break-all" }}>{issuedToken}</code>
                            <Button
                                size="small"
                                leadingVisual={CopyIcon}
                                onClick={async () => {
                                    if (await copyText(issuedToken)) {
                                        showFlash(t("tokenCopiedFlash"), "success");
                                    } else {
                                        showFlash(tCommon("copyFailed"), "danger");
                                    }
                                }}
                            >
                                {t("copyButton")}
                            </Button>
                        </span>
                    }
                    onDismiss={() => setIssuedToken(null)}
                />
            ) : null}

            <div className="overview-split">
                <section className="gh-box">
                    <div className="gh-box-header">
                        <span className="gh-box-title">{t("currentStatus")}</span>
                        <HealthLabel status={status?.status} />
                    </div>
                    <div className="gh-box-body">
                        <Text
                            size="small"
                            style={{ color: "var(--fgColor-muted)" }}
                        >
                            {t("observedAndValidUntil", {
                                observedAt: formatDateTime(status?.observedAt, locale),
                                validUntil: formatDateTime(status?.validUntil, locale),
                            })}
                        </Text>
                        {status?.reason ? (
                            <Text size="small">
                                {status.reason === "heartbeat_timeout"
                                    ? t("heartbeatTimeout")
                                    : status.reason}
                            </Text>
                        ) : null}
                    </div>
                </section>

                <section className="gh-box">
                    <div className="gh-box-header">
                        <span className="gh-box-title">{t("availabilitySettings")}</span>
                        <Text
                            size="small"
                            style={{ color: "var(--fgColor-muted)" }}
                        >
                            {t("staleThresholdValue", { seconds: service.staleAfterSeconds })}
                        </Text>
                    </div>
                    <div
                        className="gh-box-body"
                        style={{ display: "grid", gap: 12 }}
                    >
                        {(["maintenance", "critical"] as const).map((field) => {
                            const label =
                                field === "maintenance"
                                    ? t("maintenanceStatus")
                                    : t("criticalOptionTitle");
                            return (
                                <div
                                    key={field}
                                    style={{
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "space-between",
                                        gap: 12,
                                    }}
                                >
                                    <Text>{label}</Text>
                                    <LabeledToggle
                                        id={`service-${field}`}
                                        label={label}
                                        checked={values[field]}
                                        disabled={!canManage}
                                        pending={togglePending}
                                        onChange={() => void toggle(field)}
                                    />
                                </div>
                            );
                        })}
                        <Text
                            size="small"
                            style={{ color: "var(--fgColor-muted)" }}
                        >
                            {t("criticalOptionDesc")}
                        </Text>
                    </div>
                </section>
            </div>

            {canManageCredentials && (
                <details className="gh-box">
                    <summary
                        className="gh-box-header"
                        style={{ cursor: "pointer", display: "list-item" }}
                    >
                        <span className="gh-box-title">{t("heartbeatSetup")}</span>
                    </summary>
                    <div className="gh-box-body">
                        <Text as="p">{t("heartbeatSetupHelp")}</Text>
                        <code
                            className="gh-code"
                            style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                        >
                            {`node scripts/lobby-heartbeat.mjs ${heartbeatUrl} ${Math.min(
                                30,
                                Math.floor(service.staleAfterSeconds / 2),
                            )} http://127.0.0.1:8080/health`}
                        </code>
                    </div>
                </details>
            )}

            {canManageCredentials ? (
                <AdminDataTable
                    title={t("credentialsTitle")}
                    data={credentials}
                    columns={columns}
                    actions={
                        <Button
                            variant="primary"
                            leadingVisual={PlusIcon}
                            onClick={() => {
                                setError(null);
                                setCreateOpen(true);
                            }}
                        >
                            {t("createCredential")}
                        </Button>
                    }
                    emptyTitle={t("noCredentialsTitle")}
                    emptyDescription={t("noCredentialsDesc")}
                />
            ) : (
                <Banner
                    variant="info"
                    title={t("noCredentialsPermission")}
                />
            )}

            {createOpen ? (
                <FormDialog
                    title={t("createCredentialDialogTitle")}
                    subtitle={t("createCredentialDialogSubtitle")}
                    confirmLabel={tCommon("create")}
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setCreateOpen(false);
                            setError(null);
                        }
                    }}
                    onConfirm={() => {
                        void createCredential();
                    }}
                >
                    <div className="gh-dialog-stack">
                        {error ? (
                            <Banner
                                variant="critical"
                                title={error}
                            />
                        ) : null}
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">
                                    {t("targetServiceLabel")}
                                </span>
                                <span className="gh-dialog-kv-value">
                                    {service.name} (<code className="gh-code">{service.slug}</code>)
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("scopeLabel")}</span>
                                <span className="gh-dialog-kv-value">
                                    {t.rich("scopeHeartbeatDesc", {
                                        code: (chunks) => <code className="gh-code">{chunks}</code>,
                                    })}
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">
                                    {t("securityNoticeLabel")}
                                </span>
                                <span className="gh-dialog-kv-value">{t("tokenOnceNotice")}</span>
                            </div>
                        </div>
                        <Text
                            size="small"
                            style={{ color: "var(--fgColor-muted)" }}
                        >
                            {t("createCredentialHint")}
                        </Text>
                    </div>
                </FormDialog>
            ) : null}

            {revokeTarget ? (
                <ConfirmDialog
                    title={t("revokeCredentialDialogTitle")}
                    confirmLabel={t("revokeConfirm")}
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setRevokeTarget(null);
                            setError(null);
                        }
                    }}
                    onConfirm={() => {
                        void revokeCredential();
                    }}
                >
                    {error ? (
                        <Banner
                            variant="critical"
                            title={error}
                        />
                    ) : null}
                    <div className="gh-dialog-summary">
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("tokenPrefixLabel")}</span>
                            <span className="gh-dialog-kv-value">
                                <code className="gh-code">{revokeTarget.tokenPrefix}…</code>
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("colLastUsedAt")}</span>
                            <span className="gh-dialog-kv-value">
                                {formatDateTime(revokeTarget.lastUsedAt, locale)}
                            </span>
                        </div>
                    </div>
                    <Text>
                        {t.rich("revokeCredentialConfirmDesc", {
                            code: (chunks) => <code className="gh-code">{chunks}</code>,
                        })}
                    </Text>
                </ConfirmDialog>
            ) : null}
        </div>
    );
}
