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
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useMutation, keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { queryString, type QueryOf } from "@/api/contract";
import { CursorPagination } from "@/components/cursor-pagination";
import { ListResults } from "@/components/list-results";
import { invalidateProject, refreshAfterWrite } from "@/app/query-client";
import { AdminDataTable } from "@/components/admin-data-table";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useFlash } from "@/components/flash";
import { FormDialog } from "@/components/form-dialog";
import { ListToolbar } from "@/components/list-toolbar";
import { useListFilters } from "@/components/use-list-filters";
import {
    signingKeyUsageValues,
    type SignatureScheme,
    type SigningKeyUsage,
} from "@/features/distribution/model";
import {
    changeKeyState,
    enrollKey,
    keyHistory,
    type SigningKeyDto,
} from "@/features/distribution/queries";
import { useProjectScope } from "@/features/projects/queries";
import { localizeApiError } from "@/i18n/errors";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";

const USAGE_LABEL_KEYS = {
    sparkle_feed: "usageSparkleFeed",
    sparkle_archive: "usageSparkleArchive",
    apt_repo: "usageAptRepo",
    rpm_repo: "usageRpmRepo",
    rpm_package: "usageRpmPackage",
} as const;

const USAGE_CAPTIONS = {
    sparkle_feed: "sparkleCaption",
    sparkle_archive: "archiveCaption",
    apt_repo: "aptCaption",
    rpm_repo: "rpmRepoCaption",
    rpm_package: "rpmPackageCaption",
} as const;

function isOpenPgpUsage(usage: SigningKeyUsage): boolean {
    return usage === "apt_repo" || usage === "rpm_repo" || usage === "rpm_package";
}

function defaultScheme(usage: SigningKeyUsage): SignatureScheme {
    if (usage === "sparkle_archive") {
        return "ed25519";
    }

    return isOpenPgpUsage(usage) ? "openpgp-rsa4096" : "ml-dsa-87";
}

function schemeOptions(usage: SigningKeyUsage): SignatureScheme[] {
    if (usage === "sparkle_archive") {
        return ["ed25519"];
    }

    return isOpenPgpUsage(usage)
        ? ["openpgp-rsa4096", "openpgp-pqc-mldsa87"]
        : ["ml-dsa-87", "rsa-4096"];
}

type PendingStateChange = {
    key: SigningKeyDto;
    targetState: "retired" | "revoked";
};

function formatKeyId(keyId: string): string {
    return keyId.length > 24 ? `${keyId.slice(0, 12)}…${keyId.slice(-8)}` : keyId;
}

export function SigningKeysManager({
    projectId,
    filters,
    canManage,
}: {
    projectId: string;
    filters: QueryOf<"distributionKeyHistory">;
    canManage: boolean;
}) {
    const t = useTranslations("SigningKeys");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const scope = useProjectScope();
    const changed = refreshAfterWrite(() =>
        invalidateProject(scope, "distribution", "release-settings", "overview", "summary"),
    );
    const update = useMutation({
        mutationFn: (args: Parameters<typeof changeKeyState>) => changeKeyState(...args),
        onSettled: changed,
    });
    const enroll = useMutation({
        mutationFn: (args: Parameters<typeof enrollKey>) => enrollKey(...args),
        onSettled: changed,
    });
    const { showFlash } = useFlash();
    const [open, setOpen] = useState(false);
    const { params, changeFilters, changing } = useListFilters();
    const result = useQuery({
        ...keyHistory(scope, filters),
        placeholderData: keepPreviousData,
    });
    const [revision, setRevision] = useState(0);
    const busy = changing || result.isPlaceholderData || result.isPending;
    const page = result.data;
    const query = params.getAll("usage");

    function setUsageFilter(usage: SigningKeyUsage | "all") {
        changeFilters({
            usage: usage === "all" ? "" : usage,
        });
    }

    const usageFilter =
        query.length === 1
            ? (signingKeyUsageValues.find((value) => value === query[0]) ?? "all")
            : "all";
    const [usage, setUsage] = useState<SigningKeyUsage | "">("");
    const [scheme, setScheme] = useState<SignatureScheme>("ml-dsa-87");
    const [digest, setDigest] = useState("");
    const [publicKey, setPublicKey] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [stateChange, setStateChange] = useState<PendingStateChange | null>(null);
    const [statePending, setStatePending] = useState(false);

    function selectKey(key: SigningKeyDto, targetState: PendingStateChange["targetState"]) {
        if (page) {
            setRevision(page.revision);
            setStateChange({ key, targetState });
        }
    }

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
                <Label variant="secondary">{t(USAGE_LABEL_KEYS[key.usage])}</Label>
            ),
        },
        {
            id: "keyId",
            header: t("colKeyId"),
            renderCell: (key) => (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <code
                        className="gh-code"
                        title={key.keyId}
                    >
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
                <Label
                    variant={
                        key.state === "active"
                            ? "success"
                            : key.state === "revoked"
                              ? "danger"
                              : "secondary"
                    }
                >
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
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)" }}
                >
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
                    {key.state === "active" ? (
                        <Button
                            size="small"
                            variant="invisible"
                            onClick={() => selectKey(key, "retired")}
                        >
                            {t("retireAction")}
                        </Button>
                    ) : null}
                    {key.state === "revoked" ? null : (
                        <Button
                            size="small"
                            variant="danger"
                            onClick={() => selectKey(key, "revoked")}
                        >
                            {t("revokeAction")}
                        </Button>
                    )}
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
            await update.mutateAsync([
                revision,
                projectId,
                stateChange.key,
                stateChange.targetState,
            ]);

            showFlash(
                stateChange.targetState === "revoked" ? t("revokedFlash") : t("retiredFlash"),
                "success",
            );
            setStateChange(null);
        } catch (updateError) {
            showFlash(localizeApiError(updateError, tApiErrors, t("updateFailed")), "danger");
        } finally {
            setStatePending(false);
        }
    }

    function selectUsage(next: SigningKeyUsage | "") {
        setError(null);
        setUsage(next);
        if (next && (!open || !usage || !schemeOptions(next).includes(scheme))) {
            setScheme(defaultScheme(next));
        }
    }

    const openPgp = !!usage && isOpenPgpUsage(usage);
    const schemes = usage ? schemeOptions(usage) : [];
    const keyText = publicKey.trim();
    const tokenValid = /^[a-f0-9]{64}$/.test(digest.trim());
    const keyError = /-----BEGIN [^\r\n-]*PRIVATE KEY(?: BLOCK)?-----/i.test(keyText)
        ? t("privateKeyError")
        : keyText.startsWith("-----BEGIN ")
            && openPgp !== keyText.startsWith("-----BEGIN PGP PUBLIC KEY BLOCK-----")
          ? t(openPgp ? "openPgpFormat" : "spkiFormat")
          : "";

    async function create() {
        if (!usage || !keyText || keyError || !tokenValid || pending) {
            return;
        }

        setPending(true);
        setError(null);
        try {
            await enroll.mutateAsync([revision, projectId, usage, scheme, keyText, digest.trim()]);

            setDigest("");

            if (usageFilter !== "all" && usage !== usageFilter) {
                setUsageFilter(usage);
            }

            showFlash(t("registeredFlash"), "success");
            setOpen(false);
            setPublicKey("");
        } catch (createError) {
            setError(localizeApiError(createError, tApiErrors, t("registerFailed")));
        } finally {
            setPending(false);
        }
    }

    const emptyDescription =
        usageFilter === "all"
            ? t("emptyDesc")
            : t(isOpenPgpUsage(usageFilter) ? "openPgpFormat" : "spkiFormat");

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
                                    value === "all" ? "all" : (value as SigningKeyUsage),
                                );
                            }}
                        >
                            <Select.Option value="all">{t("allUsages")}</Select.Option>
                            {signingKeyUsageValues.map((value) => (
                                <Select.Option
                                    key={value}
                                    value={value}
                                >
                                    {t(USAGE_LABEL_KEYS[value])}
                                </Select.Option>
                            ))}
                        </Select>
                    </FormControl>
                }
                action={
                    canManage ? (
                        <Button
                            variant="primary"
                            leadingVisual={PlusIcon}
                            disabled={busy || !page}
                            onClick={() => {
                                if (!page) {
                                    return;
                                }
                                selectUsage(usageFilter === "all" ? "" : usageFilter);
                                setRevision(page.revision);
                                setOpen(true);
                            }}
                        >
                            {t("registerButton")}
                        </Button>
                    ) : null
                }
            />
            <ListResults
                busy={busy}
                error={result.error}
                retry={() => void result.refetch()}
            >
                {page && (
                    <>
                        <AdminDataTable
                            ariaLabel={t("listAriaLabel")}
                            data={page.items}
                            columns={columns}
                            getRowId={(key) => key.id}
                            emptyTitle={
                                usageFilter === "all"
                                    ? t("emptyTitle")
                                    : t("emptyUsage", { usage: t(USAGE_LABEL_KEYS[usageFilter]) })
                            }
                            emptyDescription={emptyDescription}
                        />
                        <CursorPagination
                            page={page}
                            pending={busy}
                            href={(cursor) =>
                                `/admin/organizations/${scope.orgId}/projects/${projectId}/settings/signing-keys${queryString(
                                    { ...filters, cursor },
                                )}`
                            }
                        />
                    </>
                )}
            </ListResults>
            {open ? (
                <FormDialog
                    title={t("registerDialogTitle")}
                    subtitle={t("registerDialogSubtitle")}
                    confirmLabel={t("registerConfirm")}
                    width="xlarge"
                    pending={pending}
                    confirmDisabled={!usage || !keyText || !!keyError || !tokenValid}
                    onCancel={() => {
                        if (!pending) {
                            setOpen(false);
                            setPublicKey("");
                            setDigest("");
                            setError(null);
                        }
                    }}
                    onConfirm={() => void create()}
                >
                    <div className="gh-dialog-stack">
                        {error ? (
                            <Banner
                                variant="critical"
                                title={error}
                            />
                        ) : null}
                        <FormControl
                            disabled={pending}
                            required
                        >
                            <FormControl.Label>{t("usageLabel")}</FormControl.Label>
                            <Select
                                block
                                value={usage}
                                onChange={(event) =>
                                    selectUsage(event.target.value as SigningKeyUsage)
                                }
                            >
                                <Select.Option
                                    value=""
                                    disabled
                                >
                                    {t("selectUsage")}
                                </Select.Option>
                                {signingKeyUsageValues.map((value) => (
                                    <Select.Option
                                        key={value}
                                        value={value}
                                    >
                                        {t(USAGE_LABEL_KEYS[value])}
                                    </Select.Option>
                                ))}
                            </Select>
                            {usage && (
                                <FormControl.Caption>
                                    {t(USAGE_CAPTIONS[usage])}
                                </FormControl.Caption>
                            )}
                        </FormControl>
                        {usage && (
                            <>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>{t("schemeLabel")}</FormControl.Label>
                                    {scheme === "ed25519" ? (
                                        <Text>Ed25519</Text>
                                    ) : (
                                        <SegmentedControl
                                            aria-label={t("schemeLabel")}
                                            fullWidth
                                            onChange={(index) => {
                                                if (!pending) {
                                                    const next = schemes[index];

                                                    if (next) {
                                                        setError(null);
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
                                                        ? "ML-DSA-87 + Ed448"
                                                        : value === "openpgp-rsa4096"
                                                          ? "RSA-4096"
                                                          : value === "ml-dsa-87"
                                                            ? "ML-DSA-87"
                                                            : "RSA-4096"}
                                                </SegmentedControl.Button>
                                            ))}
                                        </SegmentedControl>
                                    )}
                                    <FormControl.Caption>
                                        {scheme === "ed25519"
                                            ? t("archiveFormat")
                                            : openPgp
                                              ? t("openPgpFormat")
                                              : scheme === "ml-dsa-87"
                                                ? t("mldsaCaption")
                                                : t("rsaCaption")}
                                    </FormControl.Caption>
                                </FormControl>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>
                                        {openPgp ? t("openpgpPublicKeyLabel") : t("publicKeyLabel")}
                                    </FormControl.Label>
                                    <Textarea
                                        block
                                        rows={8}
                                        resize="vertical"
                                        style={{
                                            fontFamily: "var(--fontStack-monospace)",
                                            fontSize: 12,
                                        }}
                                        placeholder={
                                            scheme === "ed25519"
                                                ? "Base64"
                                                : openPgp
                                                  ? "-----BEGIN PGP PUBLIC KEY BLOCK-----\n...\n-----END PGP PUBLIC KEY BLOCK-----"
                                                  : "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"
                                        }
                                        value={publicKey}
                                        onChange={(event) => {
                                            setError(null);
                                            setPublicKey(event.target.value);
                                        }}
                                    />
                                    {keyError && (
                                        <FormControl.Validation variant="error">
                                            {keyError}
                                        </FormControl.Validation>
                                    )}
                                    <FormControl.Caption>
                                        <span
                                            style={{
                                                display: "inline-flex",
                                                alignItems: "center",
                                                gap: 4,
                                            }}
                                        >
                                            <KeyIcon size={12} />
                                            <span>
                                                {openPgp
                                                    ? t("openpgpCaption")
                                                    : scheme === "ed25519"
                                                      ? t("archiveFormat")
                                                      : t("fingerprintCaption")}
                                            </span>
                                        </span>
                                    </FormControl.Caption>
                                </FormControl>
                                <FormControl
                                    required
                                    disabled={pending}
                                >
                                    <FormControl.Label>{t("tokenDigest")}</FormControl.Label>
                                    <TextInput
                                        block
                                        autoComplete="off"
                                        value={digest}
                                        onChange={(e) =>
                                            setDigest(e.target.value.trim().toLowerCase())
                                        }
                                    />
                                    <FormControl.Caption>
                                        {t("tokenDigestHint")}
                                    </FormControl.Caption>
                                </FormControl>
                            </>
                        )}
                    </div>
                </FormDialog>
            ) : null}

            {stateChange ? (
                <ConfirmDialog
                    title={
                        stateChange.targetState === "revoked"
                            ? t("revokeDialogTitle")
                            : t("retireDialogTitle")
                    }
                    confirmLabel={
                        stateChange.targetState === "revoked"
                            ? t("revokeConfirm")
                            : stateChange.key.dependentPackages?.length
                              ? t("reviewDone")
                              : t("retireConfirm")
                    }
                    confirmButtonType={stateChange.targetState === "revoked" ? "danger" : "primary"}
                    pending={statePending}
                    onCancel={() => {
                        if (!statePending) {
                            setStateChange(null);
                        }
                    }}
                    onConfirm={() =>
                        stateChange.targetState === "retired"
                        && stateChange.key.dependentPackages?.length
                            ? setStateChange(null)
                            : void confirmStateChange()
                    }
                >
                    <div className="gh-dialog-summary">
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("usageLabel")}</span>
                            <span className="gh-dialog-kv-value">
                                <Label variant="secondary">
                                    {t(USAGE_LABEL_KEYS[stateChange.key.usage])}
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
                    {stateChange.key.dependentPackages?.length ? (
                        <>
                            <Text>
                                {t(
                                    stateChange.targetState === "retired"
                                        ? "rpmInUse"
                                        : "rpmRevocation",
                                )}
                            </Text>
                            <ul
                                style={{
                                    maxHeight: 180,
                                    overflow: "auto",
                                    overflowWrap: "anywhere",
                                }}
                            >
                                {stateChange.key.dependentPackages.map((name) => (
                                    <li key={name}>{name}</li>
                                ))}
                            </ul>
                        </>
                    ) : (
                        <Text>
                            {t(stateChange.targetState === "revoked" ? "revokeDesc" : "retireDesc")}
                        </Text>
                    )}
                </ConfirmDialog>
            ) : null}
        </div>
    );
}
