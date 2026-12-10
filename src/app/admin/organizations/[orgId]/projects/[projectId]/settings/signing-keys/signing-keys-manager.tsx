"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";
import type { SigningKeyDto } from "@/modules/signing/schemas";
import { CopyIcon, KeyIcon, PlusIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    IconButton,
    Label,
    SegmentedControl,
    Select,
    Text,
    Textarea,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

type SigningKeyUsage =
    | "manifest"
    | "sparkle_feed"
    | "apt_repo"
    | "rpm_repo"
    | "rpm_package";
type SignatureScheme =
    | "ml-dsa-87"
    | "rsa-4096"
    | "openpgp-rsa4096"
    | "openpgp-pqc-mldsa87";

const USAGE_VALUES: SigningKeyUsage[] = [
    "manifest",
    "sparkle_feed",
    "apt_repo",
    "rpm_repo",
    "rpm_package",
];

const USAGE_LABEL_KEYS = {
    manifest: "usageManifest",
    sparkle_feed: "usageSparkleFeed",
    apt_repo: "usageAptRepo",
    rpm_repo: "usageRpmRepo",
    rpm_package: "usageRpmPackage",
} as const;

function isOpenPgpUsage(usage: SigningKeyUsage): boolean {
    return usage === "apt_repo" || usage === "rpm_repo" || usage === "rpm_package";
}

function defaultScheme(usage: SigningKeyUsage): SignatureScheme {
    return isOpenPgpUsage(usage)
        ? "openpgp-rsa4096"
        : "ml-dsa-87";
}

function schemeOptions(usage: SigningKeyUsage): SignatureScheme[] {
    return isOpenPgpUsage(usage)
        ? ["openpgp-rsa4096", "openpgp-pqc-mldsa87"]
        : ["ml-dsa-87", "rsa-4096"];
}

type PendingStateChange = {
    key: SigningKeyDto;
    targetState: "retired" | "revoked";
};

function formatKeyId(keyId: string): string {
    return keyId.length > 24
        ? `${keyId.slice(0, 12)}…${keyId.slice(-8)}`
        : keyId;
}

export function SigningKeysManager(
    {
        organizationId,
        projectId,
        initialKeys,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        initialKeys: SigningKeyDto[];
        canManage: boolean;
    },
) {
    const t = useTranslations("SigningKeys");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const router = useRouter();
    const { showFlash } = useFlash();
    const [open, setOpen] = useState(false);
    const [usageFilter, setUsageFilter] = useState<SigningKeyUsage | "all">("all");
    const [usage, setUsage] = useState<SigningKeyUsage>("manifest");
    const [scheme, setScheme] = useState<SignatureScheme>("ml-dsa-87");
    const [publicKey, setPublicKey] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [stateChange, setStateChange] = useState<PendingStateChange | null>(null);
    const [statePending, setStatePending] = useState(false);

    const visibleKeys = useMemo(
        () =>
            usageFilter === "all"
                ? initialKeys
                : initialKeys.filter((key) => key.usage === usageFilter),
        [initialKeys, usageFilter],
    );

    const columns: Column<SigningKeyDto>[] = [
        {
            id: "scheme",
            header: t("colScheme"),
            rowHeader: true,
            renderCell: (key) => <Label variant="accent">{key.scheme}</Label>,
        },
        {
            id: "usage",
            header: t("colUsage"),
            renderCell: (key) => (
                <Label variant="secondary">
                    {t(USAGE_LABEL_KEYS[key.usage as SigningKeyUsage])}
                </Label>
            ),
        },
        {
            id: "keyId",
            header: t("colKeyId"),
            renderCell: (key) => (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <code className="gh-code" title={key.keyId}>
                        {formatKeyId(key.keyId)}
                    </code>
                    <IconButton
                        aria-label={t("copyKeyIdAriaLabel", { keyId: key.keyId })}
                        title={t("copyKeyIdTitle")}
                        icon={CopyIcon}
                        size="small"
                        variant="invisible"
                        onClick={async () => {
                            if (await copyText(key.keyId)) {
                                showFlash(t("keyIdCopiedFlash"), "success");
                            } else {
                                showFlash(tCommon("copyFailed"), "danger");
                            }
                        }}
                    />
                </span>
            ),
        },
        {
            id: "state",
            header: t("colState"),
            renderCell: (key) => (
                <Label variant={key.state === "active"
                    ? "success"
                    : key.state === "revoked"
                        ? "danger"
                        : "secondary"}>
                    {key.state === "active"
                        ? t("stateActive")
                        : key.state === "revoked"
                            ? t("stateRevoked")
                            : t("stateRetired")}
                </Label>
            ),
        },
        {
            id: "createdAt",
            header: t("colCreatedAt"),
            renderCell: (key) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(key.createdAt, locale)}
                </Text>
            ),
        },
    ];
    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (key) => (
                <span style={{ display: "inline-flex", gap: 4 }}>
                    {key.state === "active"
                        ? (
                            <Button
                                size="small"
                                variant="invisible"
                                onClick={() => setStateChange({ key, targetState: "retired" })}
                            >
                                {t("retireAction")}
                            </Button>
                        )
                        : null}
                    {key.state !== "revoked"
                        ? (
                            <Button
                                size="small"
                                variant="danger"
                                onClick={() => setStateChange({ key, targetState: "revoked" })}
                            >
                                {t("revokeAction")}
                            </Button>
                        )
                        : null}
                </span>
            ),
        });
    }

    async function confirmStateChange() {
        if (!stateChange || statePending) {
            return;
        }
        setStatePending(true);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/signing-keys/${stateChange.key.keyId}`,
                {
                    method: "PATCH",
                    body: JSON.stringify({
                        state: stateChange.targetState,
                        usage: stateChange.key.usage,
                    }),
                },
            );
            showFlash(
                stateChange.targetState === "revoked"
                    ? t("revokedFlash")
                    : t("retiredFlash"),
                "success",
            );
            setStateChange(null);
            router.refresh();
        } catch (updateError) {
            showFlash(localizeApiError(updateError, tApiErrors, t("updateFailed")), "danger");
        } finally {
            setStatePending(false);
        }
    }

    async function create() {
        if (!publicKey.trim() || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/signing-keys`,
                {
                    method: "POST",
                    body: JSON.stringify({ usage, scheme, publicKey }),
                },
            );
            showFlash(t("registeredFlash"), "success");
            setOpen(false);
            setPublicKey("");
            router.refresh();
        } catch (createError) {
            setError(localizeApiError(createError, tApiErrors, t("registerFailed")));
        } finally {
            setPending(false);
        }
    }

    const usageCaption = usage === "apt_repo"
        ? t("aptCaption")
        : usage === "rpm_repo"
            ? t("rpmRepoCaption")
            : usage === "rpm_package"
                ? t("rpmPackageCaption")
                : null;
    const openPgp = isOpenPgpUsage(usage);
    const schemes = schemeOptions(usage);

    return (
        <div style={{ display: "grid", gap: 16 }}>
            <ListToolbar
                filters={
                    <FormControl>
                        <FormControl.Label visuallyHidden>
                            {t("usageFilterAriaLabel")}
                        </FormControl.Label>
                        <Select
                            aria-label={t("usageFilterAriaLabel")}
                            value={usageFilter}
                            onChange={(event) => {
                                const value = event.target.value;
                                setUsageFilter(
                                    value === "all"
                                        ? "all"
                                        : value as SigningKeyUsage,
                                );
                            }}
                        >
                            <Select.Option value="all">{t("allUsages")}</Select.Option>
                            {USAGE_VALUES.map((value) => (
                                <Select.Option key={value} value={value}>
                                    {t(USAGE_LABEL_KEYS[value])}
                                </Select.Option>
                            ))}
                        </Select>
                    </FormControl>
                }
                action={
                    canManage
                        ? (
                            <Button
                                variant="primary"
                                leadingVisual={PlusIcon}
                                onClick={() => {
                                    setError(null);
                                    setUsage("manifest");
                                    setScheme("ml-dsa-87");
                                    setOpen(true);
                                }}
                            >
                                {t("registerButton")}
                            </Button>
                        )
                        : null
                }
            />
            <AdminDataTable
                ariaLabel={t("listAriaLabel")}
                data={visibleKeys}
                columns={columns}
                getRowId={(key) => key.id}
                emptyTitle={t("emptyTitle")}
                emptyDescription={t("emptyDesc")}
            />
            {open
                ? (
                    <FormDialog
                        title={t("registerDialogTitle")}
                        subtitle={t("registerDialogSubtitle")}
                        confirmLabel={t("registerConfirm")}
                        width="xlarge"
                        pending={pending}
                        confirmDisabled={!publicKey.trim()}
                        onCancel={() => {
                            if (!pending) {
                                setOpen(false);
                                setPublicKey("");
                                setError(null);
                            }
                        }}
                        onConfirm={() => void create()}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <FormControl disabled={pending}>
                                <FormControl.Label>{t("usageLabel")}</FormControl.Label>
                                <Select
                                    value={usage}
                                    onChange={(event) => {
                                        const next = event.target.value as SigningKeyUsage;
                                        setUsage(next);
                                        setScheme(defaultScheme(next));
                                    }}
                                >
                                    {USAGE_VALUES.map((value) => (
                                        <Select.Option key={value} value={value}>
                                            {t(USAGE_LABEL_KEYS[value])}
                                        </Select.Option>
                                    ))}
                                </Select>
                                {usageCaption
                                    ? <FormControl.Caption>{usageCaption}</FormControl.Caption>
                                    : null}
                            </FormControl>
                            <FormControl disabled={pending}>
                                <FormControl.Label>{t("schemeLabel")}</FormControl.Label>
                                <SegmentedControl
                                    aria-label={t("schemeLabel")}
                                    fullWidth
                                    onChange={(index) => {
                                        if (!pending) {
                                            const next = schemes[index];
                                            if (next) {
                                                setScheme(next);
                                            }
                                        }
                                    }}
                                >
                                    {schemes.map((value) => (
                                        <SegmentedControl.Button
                                            key={value}
                                            selected={scheme === value}
                                        >
                                            {value === "openpgp-pqc-mldsa87"
                                                ? "OpenPGP ML-DSA-87+Ed448"
                                                : value === "openpgp-rsa4096"
                                                    ? "OpenPGP RSA-4096"
                                                    : value === "ml-dsa-87"
                                                        ? "ML-DSA-87"
                                                        : "RSA-4096"}
                                        </SegmentedControl.Button>
                                    ))}
                                </SegmentedControl>
                                <FormControl.Caption>
                                    {openPgp
                                        ? t("openpgpCaption")
                                        : scheme === "ml-dsa-87"
                                            ? t("mldsaCaption")
                                            : t("rsaCaption")}
                                </FormControl.Caption>
                            </FormControl>
                            <FormControl disabled={pending}>
                                <FormControl.Label>
                                    {openPgp
                                        ? t("openpgpPublicKeyLabel")
                                        : t("publicKeyLabel")}
                                </FormControl.Label>
                                <Textarea
                                    block
                                    rows={8}
                                    resize="vertical"
                                    style={{
                                        fontFamily: "var(--fontStack-monospace)",
                                        fontSize: 12,
                                    }}
                                    placeholder={openPgp
                                        ? "-----BEGIN PGP PUBLIC KEY BLOCK-----\n...\n-----END PGP PUBLIC KEY BLOCK-----"
                                        : "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"}
                                    value={publicKey}
                                    onChange={(event) => setPublicKey(event.target.value)}
                                />
                                <FormControl.Caption>
                                    <span style={{
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 4,
                                    }}>
                                        <KeyIcon size={12}/>
                                        <span>
                                            {openPgp
                                                ? t("openpgpCaption")
                                                : t("fingerprintCaption")}
                                        </span>
                                    </span>
                                </FormControl.Caption>
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {stateChange
                ? (
                    <ConfirmDialog
                        title={stateChange.targetState === "revoked"
                            ? t("revokeDialogTitle")
                            : t("retireDialogTitle")}
                        confirmLabel={stateChange.targetState === "revoked"
                            ? t("revokeConfirm")
                            : t("retireConfirm")}
                        confirmButtonType={stateChange.targetState === "revoked"
                            ? "danger"
                            : "primary"}
                        pending={statePending}
                        onCancel={() => {
                            if (!statePending) {
                                setStateChange(null);
                            }
                        }}
                        onConfirm={() => void confirmStateChange()}
                    >
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("usageLabel")}</span>
                                <span className="gh-dialog-kv-value">
                                    <Label variant="secondary">
                                        {t(USAGE_LABEL_KEYS[stateChange.key.usage as SigningKeyUsage])}
                                    </Label>
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("schemeLabel")}</span>
                                <span className="gh-dialog-kv-value">
                                    <Label variant="accent">{stateChange.key.scheme}</Label>
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("colKeyId")}</span>
                                <span className="gh-dialog-kv-value">
                                    <code className="gh-code">{stateChange.key.keyId}</code>
                                </span>
                            </div>
                        </div>
                        <Text>
                            {stateChange.targetState === "revoked"
                                ? t("revokeDesc")
                                : t("retireDesc")}
                        </Text>
                    </ConfirmDialog>
                )
                : null}
        </div>
    );
}
