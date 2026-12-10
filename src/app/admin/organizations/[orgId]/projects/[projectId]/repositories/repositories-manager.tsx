"use client";

import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { EmptyState } from "@/components/admin/empty-state";
import { FileDropzone } from "@/components/admin/file-dropzone";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { LabeledToggle } from "@/components/admin/labeled-toggle";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { fileToText } from "@/lib/file";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto } from "@/modules/projects/schemas";
import type {
    ChannelRepoMembershipDto,
    ChannelRepoPointerDto,
    ProjectRepoConfigDto,
    RepoPackageDto,
    RepoPublicationDto,
} from "@/modules/repositories/schemas";
import {
    CopyIcon,
    DownloadIcon,
    GitBranchIcon,
    HistoryIcon,
    KeyIcon,
    PackageIcon,
    PlusIcon,
    ServerIcon,
    SyncIcon,
    TrashIcon,
} from "@primer/octicons-react";
import {
    Banner,
    Button,
    CounterLabel,
    FormControl,
    IconButton,
    Label,
    Select,
    Text,
    Textarea,
    TextInput,
} from "@primer/react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";

type RepoFormat = "apt" | "rpm";
type RpmArch = "x86_64" | "aarch64";

type ConfigForm = {
    enabled: boolean;
    allowedPackageNames: string;
    aptOrigin: string;
    aptLabel: string;
    aptComponent: string;
    aptValidUntilDays: string;
    rpmRequirePackageSig: boolean;
    retentionDays: string;
    maxVersionsPerChannel: string;
};

const EMPTY_CONFIG_FORM: ConfigForm = {
    enabled: true,
    allowedPackageNames: "",
    aptOrigin: "",
    aptLabel: "",
    aptComponent: "main",
    aptValidUntilDays: "14",
    rpmRequirePackageSig: true,
    retentionDays: "30",
    maxVersionsPerChannel: "5",
};

function toConfigForm(config: ProjectRepoConfigDto | undefined): ConfigForm {
    return !config
        ? EMPTY_CONFIG_FORM
        : {
            enabled: config.enabled,
            allowedPackageNames: config.allowedPackageNames.join("\n"),
            aptOrigin: config.aptOrigin,
            aptLabel: config.aptLabel,
            aptComponent: config.aptComponent,
            aptValidUntilDays: String(config.aptValidUntilDays),
            rpmRequirePackageSig: config.rpmRequirePackageSig,
            retentionDays: String(config.retentionDays),
            maxVersionsPerChannel: String(config.maxVersionsPerChannel),
        };
}

function parseNames(value: string): string[] {
    return value
        .split(/[\n,]+/)
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
}

function normalizeConfig(form: ConfigForm): ConfigForm {
    return {
        ...form,
        allowedPackageNames: parseNames(form.allowedPackageNames).join("\n"),
        aptOrigin: form.aptOrigin.trim(),
        aptLabel: form.aptLabel.trim(),
        aptComponent: form.aptComponent.trim(),
        aptValidUntilDays: form.aptValidUntilDays.trim(),
        retentionDays: form.retentionDays.trim(),
        maxVersionsPerChannel: form.maxVersionsPerChannel.trim(),
    };
}

function configSignature(form: ConfigForm): string {
    return JSON.stringify(normalizeConfig(form));
}

function packageStateVariant(
    state: RepoPackageDto["state"],
): "success" | "attention" | "danger" | "secondary" {
    if (state === "verified") {
        return "success";
    }
    if (state === "verifying" || state === "pending_upload") {
        return "attention";
    }
    if (state === "rejected") {
        return "danger";
    }
    return "secondary";
}

function publicationStateVariant(
    state: RepoPublicationDto["state"],
): "success" | "attention" | "danger" | "secondary" {
    if (state === "verified") {
        return "success";
    }
    if (state === "building" || state === "awaiting_signature") {
        return "attention";
    }
    if (state === "rejected") {
        return "danger";
    }
    return "secondary";
}

function formatBytes(value: number): string {
    if (value >= 1024 * 1024 * 1024) {
        return `${(value / 1024 / 1024 / 1024).toFixed(2)} GiB`;
    }
    if (value >= 1024 * 1024) {
        return `${(value / 1024 / 1024).toFixed(1)} MiB`;
    }
    return `${Math.ceil(value / 1024)} KiB`;
}

function ConfigCard(
    {
        format,
        form,
        exists,
        dirty,
        canManage,
        pending,
        error,
        onChange,
        onSave,
    }: {
        format: RepoFormat;
        form: ConfigForm;
        exists: boolean;
        dirty: boolean;
        canManage: boolean;
        pending: boolean;
        error: string | null;
        onChange: (patch: Partial<ConfigForm>) => void;
        onSave: () => void;
    },
) {
    const t = useTranslations("Repositories");
    return (
        <section className="gh-box">
            <div className="gh-box-header">
                <span className="gh-box-title">
                    {format === "apt" ? <PackageIcon size={16}/> : <ServerIcon size={16}/>}
                    <span>
                        {format === "apt"
                            ? t("aptConfigHeading")
                            : t("rpmConfigHeading")}
                    </span>
                </span>
                <Label variant={!exists
                    ? "secondary"
                    : form.enabled
                        ? "success"
                        : "secondary"}>
                    {!exists
                        ? t("statusNotConfigured")
                        : form.enabled
                            ? t("statusEnabled")
                            : t("statusDisabled")}
                </Label>
            </div>
            <div className="gh-box-body">
                {!exists
                    ? (
                        <Banner variant="info" title={t("noConfig")}/>
                    )
                    : null}
                {error
                    ? <Banner variant="critical" title={error}/>
                    : null}
                <div style={{
                    alignItems: "center",
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 12,
                    justifyContent: "space-between",
                }}>
                    <Text size="small" weight="semibold">{t("enabledLabel")}</Text>
                    <LabeledToggle
                        id={`repo-${format}-enabled`}
                        label={t("enabledLabel")}
                        checked={form.enabled}
                        disabled={!canManage || pending}
                        onChange={(checked) => onChange({ enabled: checked })}
                    />
                </div>
                <FormControl disabled={!canManage || pending}>
                    <FormControl.Label>{t("allowedPackageNamesLabel")}</FormControl.Label>
                    <Textarea
                        block
                        rows={4}
                        resize="vertical"
                        style={{ fontFamily: "var(--fontStack-monospace)", fontSize: 12 }}
                        value={form.allowedPackageNames}
                        onChange={(event) => onChange({
                            allowedPackageNames: event.target.value,
                        })}
                    />
                    <FormControl.Caption>
                        {t("allowedPackageNamesCaption")}
                    </FormControl.Caption>
                </FormControl>
                {format === "apt"
                    ? (
                        <div style={{
                            display: "grid",
                            gap: 16,
                            gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                        }}>
                            <FormControl disabled={!canManage || pending}>
                                <FormControl.Label>{t("aptOriginLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    value={form.aptOrigin}
                                    onChange={(event) => onChange({
                                        aptOrigin: event.target.value,
                                    })}
                                />
                            </FormControl>
                            <FormControl disabled={!canManage || pending}>
                                <FormControl.Label>{t("aptLabelLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    value={form.aptLabel}
                                    onChange={(event) => onChange({
                                        aptLabel: event.target.value,
                                    })}
                                />
                            </FormControl>
                            <FormControl disabled={!canManage || pending}>
                                <FormControl.Label>{t("aptComponentLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    value={form.aptComponent}
                                    onChange={(event) => onChange({
                                        aptComponent: event.target.value,
                                    })}
                                />
                            </FormControl>
                            <FormControl disabled={!canManage || pending}>
                                <FormControl.Label>{t("aptValidUntilDaysLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    inputMode="numeric"
                                    value={form.aptValidUntilDays}
                                    onChange={(event) => onChange({
                                        aptValidUntilDays: event.target.value,
                                    })}
                                />
                            </FormControl>
                        </div>
                    )
                    : (
                        <div style={{
                            alignItems: "center",
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 12,
                            justifyContent: "space-between",
                        }}>
                            <Text size="small">{t("rpmRequirePackageSigLabel")}</Text>
                            <LabeledToggle
                                id="repo-rpm-require-sig"
                                label={t("rpmRequirePackageSigLabel")}
                                checked={form.rpmRequirePackageSig}
                                disabled={!canManage || pending}
                                onChange={(checked) => onChange({
                                    rpmRequirePackageSig: checked,
                                })}
                            />
                        </div>
                    )}
                <div style={{
                    display: "grid",
                    gap: 16,
                    gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                }}>
                    <FormControl disabled={!canManage || pending}>
                        <FormControl.Label>{t("retentionDaysLabel")}</FormControl.Label>
                        <TextInput
                            block
                            inputMode="numeric"
                            value={form.retentionDays}
                            onChange={(event) => onChange({
                                retentionDays: event.target.value,
                            })}
                        />
                    </FormControl>
                    <FormControl disabled={!canManage || pending}>
                        <FormControl.Label>{t("maxVersionsPerChannelLabel")}</FormControl.Label>
                        <TextInput
                            block
                            inputMode="numeric"
                            value={form.maxVersionsPerChannel}
                            onChange={(event) => onChange({
                                maxVersionsPerChannel: event.target.value,
                            })}
                        />
                    </FormControl>
                </div>
            </div>
            <div className="gh-box-footer">
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {dirty || !exists ? t("saveHintDirty") : t("saveHintClean")}
                </Text>
                {canManage
                    ? (
                        <Button
                            variant="primary"
                            size="small"
                            disabled={pending || (!dirty && exists)}
                            loading={pending}
                            onClick={onSave}
                        >
                            {t("saveConfig")}
                        </Button>
                    )
                    : null}
            </div>
        </section>
    );
}

export function RepositoriesManager(
    {
        organizationId,
        projectId,
        organizationSlug,
        projectSlug,
        channels,
        initialConfigs,
        initialPackages,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        organizationSlug: string;
        projectSlug: string;
        channels: ChannelDto[];
        initialConfigs: ProjectRepoConfigDto[];
        initialPackages: RepoPackageDto[];
        canManage: boolean;
    },
) {
    const t = useTranslations("Repositories");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const { showFlash } = useFlash();
    const base = `/api/v3/organizations/${organizationId}/projects/${projectId}`;
    const [origin, setOrigin] = useState("");

    const initialAptConfig = initialConfigs.find((config) => config.format === "apt");
    const initialRpmConfig = initialConfigs.find((config) => config.format === "rpm");
    const [configs, setConfigs] = useState<ProjectRepoConfigDto[]>(initialConfigs);
    const [aptExists, setAptExists] = useState(Boolean(initialAptConfig));
    const [rpmExists, setRpmExists] = useState(Boolean(initialRpmConfig));
    const [aptBaseline, setAptBaseline] = useState<ConfigForm>(() =>
        toConfigForm(initialAptConfig),
    );
    const [rpmBaseline, setRpmBaseline] = useState<ConfigForm>(() =>
        toConfigForm(initialRpmConfig),
    );
    const [aptForm, setAptForm] = useState<ConfigForm>(aptBaseline);
    const [rpmForm, setRpmForm] = useState<ConfigForm>(rpmBaseline);
    const [configPending, setConfigPending] = useState<RepoFormat | null>(null);
    const [configErrors, setConfigErrors] = useState<Record<string, string | null>>({});

    const [packages, setPackages] = useState<RepoPackageDto[]>(initialPackages);
    const [packageFormat, setPackageFormat] = useState<RepoFormat | "all">("all");
    const [packagesLoading, setPackagesLoading] = useState(false);
    const [retireTarget, setRetireTarget] = useState<RepoPackageDto | null>(null);
    const [retirePending, setRetirePending] = useState(false);

    const [channelId, setChannelId] = useState(channels[0]?.id ?? "");
    const [channelFormat, setChannelFormat] = useState<RepoFormat>("apt");
    const [memberships, setMemberships] = useState<ChannelRepoMembershipDto[]>([]);
    const [membershipsLoading, setMembershipsLoading] = useState(false);
    const [addOpen, setAddOpen] = useState(false);
    const [addPackageId, setAddPackageId] = useState("");
    const [addPending, setAddPending] = useState(false);
    const [removeTarget, setRemoveTarget] = useState<ChannelRepoMembershipDto | null>(null);
    const [removePending, setRemovePending] = useState(false);
    const [snapshotArch, setSnapshotArch] = useState<RpmArch>("x86_64");
    const [snapshotPending, setSnapshotPending] = useState(false);

    const [publications, setPublications] = useState<RepoPublicationDto[]>([]);
    const [publicationsLoading, setPublicationsLoading] = useState(false);
    const [signing, setSigning] = useState<RepoPublicationDto | null>(null);
    const [signatureFiles, setSignatureFiles] = useState<{
        inRelease: File | null;
        releaseGpg: File | null;
        asc: File | null;
    }>({ inRelease: null, releaseGpg: null, asc: null });
    const [signPending, setSignPending] = useState(false);
    const [signError, setSignError] = useState<string | null>(null);

    const [pointerChannelId, setPointerChannelId] = useState(channels[0]?.id ?? "");
    const [pointers, setPointers] = useState<ChannelRepoPointerDto[]>([]);

    const aptDirty = configSignature(aptForm) !== configSignature(aptBaseline);
    const rpmDirty = configSignature(rpmForm) !== configSignature(rpmBaseline);

    const channelName = useCallback(
        (id: string) => channels.find((channel) => channel.id === id)?.name ?? id,
        [channels],
    );
    const packageStateLabel = useCallback(
        (state: RepoPackageDto["state"]) => {
            if (state === "pending_upload") {
                return t("packageStatePendingUpload");
            }
            if (state === "verifying") {
                return t("packageStateVerifying");
            }
            if (state === "verified") {
                return t("packageStateVerified");
            }
            if (state === "rejected") {
                return t("packageStateRejected");
            }
            return t("packageStateRetired");
        },
        [t],
    );
    const publicationStateLabel = useCallback(
        (state: RepoPublicationDto["state"]) => {
            if (state === "building") {
                return t("stateBuilding");
            }
            if (state === "awaiting_signature") {
                return t("stateAwaitingSignature");
            }
            if (state === "verified") {
                return t("stateVerified");
            }
            if (state === "rejected") {
                return t("stateRejected");
            }
            return t("stateSuperseded");
        },
        [t],
    );
    const publicationSourceLabel = useCallback(
        (source: RepoPublicationDto["source"]) => {
            if (source === "release") {
                return t("sourceRelease");
            }
            if (source === "withdrawal") {
                return t("sourceWithdrawal");
            }
            if (source === "renewal") {
                return t("sourceRenewal");
            }
            return t("sourceRebuild");
        },
        [t],
    );

    const loadPackages = useCallback(async () => {
        setPackagesLoading(true);
        try {
            const result = await apiFetch<{ items: RepoPackageDto[] }>(
                `${base}/repositories/packages`,
            );
            setPackages(result.items);
        } catch (error) {
            showFlash(localizeApiError(error, tApiErrors, t("loadFailed")), "danger");
        } finally {
            setPackagesLoading(false);
        }
    }, [base, showFlash, t, tApiErrors]);

    const loadPublications = useCallback(async () => {
        setPublicationsLoading(true);
        try {
            const result = await apiFetch<{ items: RepoPublicationDto[] }>(
                `${base}/repositories/publications`,
            );
            setPublications(result.items);
        } catch (error) {
            showFlash(localizeApiError(error, tApiErrors, t("loadFailed")), "danger");
        } finally {
            setPublicationsLoading(false);
        }
    }, [base, showFlash, t, tApiErrors]);

    const loadMemberships = useCallback(async () => {
        if (!channelId) {
            setMemberships([]);
            return;
        }
        setMembershipsLoading(true);
        try {
            const result = await apiFetch<{ items: ChannelRepoMembershipDto[] }>(
                `${base}/repositories/channels/${channelId}/packages?format=${channelFormat}`,
            );
            setMemberships(result.items);
        } catch (error) {
            setMemberships([]);
            showFlash(localizeApiError(error, tApiErrors, t("loadFailed")), "danger");
        } finally {
            setMembershipsLoading(false);
        }
    }, [base, channelFormat, channelId, showFlash, t, tApiErrors]);

    const loadPointers = useCallback(async () => {
        if (!pointerChannelId) {
            setPointers([]);
            return;
        }
        try {
            const result = await apiFetch<{ items: ChannelRepoPointerDto[] }>(
                `${base}/repositories/channels/${pointerChannelId}/pointers`,
            );
            setPointers(result.items);
        } catch (error) {
            setPointers([]);
            showFlash(localizeApiError(error, tApiErrors, t("loadFailed")), "danger");
        }
    }, [base, pointerChannelId, showFlash, t, tApiErrors]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            setOrigin(window.location.origin);
            void loadPackages();
            void loadPublications();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [loadPackages, loadPublications]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            void loadMemberships();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [loadMemberships]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            void loadPointers();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [loadPointers]);

    async function saveConfig(format: RepoFormat) {
        if (configPending) {
            return;
        }
        const form = normalizeConfig(format === "apt" ? aptForm : rpmForm);
        if (!form.allowedPackageNames) {
            setConfigErrors((current) => ({
                ...current,
                [format]: t("allowedPackageNamesRequired"),
            }));
            return;
        }
        setConfigPending(format);
        setConfigErrors((current) => ({ ...current, [format]: null }));
        try {
            const saved = await apiFetch<ProjectRepoConfigDto>(
                `${base}/repositories/configs/${format}`,
                {
                    method: "PUT",
                    body: JSON.stringify({
                        enabled: form.enabled,
                        allowedPackageNames: parseNames(form.allowedPackageNames),
                        ...(format === "apt"
                            ? {
                                aptOrigin: form.aptOrigin || undefined,
                                aptLabel: form.aptLabel || undefined,
                                aptComponent: form.aptComponent || undefined,
                                aptValidUntilDays: Number.parseInt(form.aptValidUntilDays, 10),
                            }
                            : {
                                rpmRequirePackageSig: form.rpmRequirePackageSig,
                            }),
                        retentionDays: Number.parseInt(form.retentionDays, 10),
                        maxVersionsPerChannel: Number.parseInt(form.maxVersionsPerChannel, 10),
                    }),
                },
            );
            setConfigs((current) => {
                const rest = current.filter((config) => config.format !== format);
                return [...rest, saved];
            });
            const baseline = toConfigForm(saved);
            if (format === "apt") {
                setAptBaseline(baseline);
                setAptForm(baseline);
                setAptExists(true);
            } else {
                setRpmBaseline(baseline);
                setRpmForm(baseline);
                setRpmExists(true);
            }
            showFlash(t("configSavedFlash"), "success");
        } catch (error) {
            setConfigErrors((current) => ({
                ...current,
                [format]: localizeApiError(error, tApiErrors, t("configSaveFailed")),
            }));
        } finally {
            setConfigPending(null);
        }
    }

    async function retire() {
        if (!retireTarget || retirePending) {
            return;
        }
        setRetirePending(true);
        try {
            await apiFetch(
                `${base}/repositories/packages/${retireTarget.id}/retire`,
                { method: "POST" },
            );
            showFlash(t("retiredFlash"), "success");
            setRetireTarget(null);
            await Promise.all([loadPackages(), loadMemberships()]);
        } catch (error) {
            showFlash(localizeApiError(error, tApiErrors, t("retireFailed")), "danger");
        } finally {
            setRetirePending(false);
        }
    }

    async function addPackage() {
        if (!addPackageId || addPending || !channelId) {
            return;
        }
        setAddPending(true);
        try {
            await apiFetch(`${base}/repositories/channels/${channelId}/packages`, {
                method: "POST",
                body: JSON.stringify({ repoPackageId: addPackageId }),
            });
            showFlash(t("addFlash"), "success");
            setAddOpen(false);
            setAddPackageId("");
            await Promise.all([loadMemberships(), loadPublications()]);
        } catch (error) {
            showFlash(localizeApiError(error, tApiErrors, t("addFailed")), "danger");
        } finally {
            setAddPending(false);
        }
    }

    async function removePackage() {
        if (!removeTarget || removePending) {
            return;
        }
        setRemovePending(true);
        try {
            await apiFetch(
                `${base}/repositories/channels/${channelId}/packages/${removeTarget.repoPackageId}`,
                { method: "DELETE" },
            );
            showFlash(t("removedFlash"), "success");
            setRemoveTarget(null);
            await Promise.all([loadMemberships(), loadPublications()]);
        } catch (error) {
            showFlash(localizeApiError(error, tApiErrors, t("removeFailed")), "danger");
        } finally {
            setRemovePending(false);
        }
    }

    async function triggerSnapshot(source: "rebuild" | "renewal") {
        if (!channelId || snapshotPending) {
            return;
        }
        setSnapshotPending(true);
        try {
            await apiFetch(
                `${base}/repositories/channels/${channelId}/snapshots`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        format: channelFormat,
                        source,
                        ...(channelFormat === "rpm" ? { repoArch: snapshotArch } : {}),
                    }),
                },
            );
            showFlash(t("triggerFlash"), "success");
            await loadPublications();
        } catch (error) {
            showFlash(localizeApiError(error, tApiErrors, t("triggerFailed")), "danger");
        } finally {
            setSnapshotPending(false);
        }
    }

    async function submitSignatures() {
        if (!signing || signPending) {
            return;
        }
        setSignPending(true);
        setSignError(null);
        try {
            const body = signing.format === "apt"
                ? {
                    inRelease: signatureFiles.inRelease
                        ? await fileToText(signatureFiles.inRelease)
                        : null,
                    releaseGpg: signatureFiles.releaseGpg
                        ? await fileToText(signatureFiles.releaseGpg)
                        : null,
                }
                : {
                    ascSignature: signatureFiles.asc
                        ? await fileToText(signatureFiles.asc)
                        : null,
                };
            if (signing.format === "apt") {
                if (!body.inRelease || !body.releaseGpg) {
                    throw new Error(t("signatureRequired"));
                }
            } else if (!body.ascSignature) {
                throw new Error(t("signatureRequired"));
            }
            await apiFetch(
                `${base}/repositories/publications/${signing.id}/signatures`,
                { method: "POST", body: JSON.stringify(body) },
            );
            showFlash(t("signaturesSubmittedFlash"), "success");
            setSigning(null);
            setSignatureFiles({ inRelease: null, releaseGpg: null, asc: null });
            await Promise.all([loadPublications(), loadPointers()]);
        } catch (error) {
            setSignError(localizeApiError(error, tApiErrors, t("signaturesFailed")));
        } finally {
            setSignPending(false);
        }
    }

    const visiblePackages = useMemo(
        () =>
            packageFormat === "all"
                ? packages
                : packages.filter((pkg) => pkg.format === packageFormat),
        [packageFormat, packages],
    );

    const availablePackages = useMemo(() => {
        const memberIds = new Set(memberships.map((membership) => membership.repoPackageId));
        return packages.filter(
            (pkg) =>
                pkg.format === channelFormat
                && pkg.state === "verified"
                && !memberIds.has(pkg.id),
        );
    }, [channelFormat, memberships, packages]);

    const originBase = origin
        ? `${origin}/v3/${organizationSlug}/${projectSlug}`
        : "";
    const pointerChannel = channels.find((channel) => channel.id === pointerChannelId);
    const aptComponent = configs.find((config) => config.format === "apt")?.aptComponent
        ?? "main";
    const aptSnippet = originBase && pointerChannel
        ? [
            `# curl -fsSL ${originBase}/deb/key.gpg | sudo tee /usr/share/keyrings/better-apiv3.gpg >/dev/null`,
            "Types: deb",
            `URIs: ${originBase}/deb`,
            `Suites: ${pointerChannel.slug}`,
            `Components: ${aptComponent}`,
            "Signed-By: /usr/share/keyrings/better-apiv3.gpg",
        ].join("\n")
        : "";
    const rpmSnippet = originBase && pointerChannel
        ? [
            `[better-apiv3-${pointerChannel.slug}]`,
            `name=${pointerChannel.name}`,
            `baseurl=${originBase}/rpm/${pointerChannel.slug}/$basearch/`,
            "enabled=1",
            "gpgcheck=1",
            "repo_gpgcheck=1",
            `gpgkey=${originBase}/rpm/key.asc`,
        ].join("\n")
        : "";
    const codeBlockStyle = {
        background: "var(--bgColor-muted)",
        borderRadius: "var(--borderRadius-medium)",
        fontSize: 12,
        margin: 0,
        overflowX: "auto" as const,
        padding: 12,
        whiteSpace: "pre-wrap" as const,
        wordBreak: "break-all" as const,
    };

    return (
        <div style={{ display: "grid", gap: 16 }}>
            {!canManage
                ? <Banner variant="info" title={t("readOnlyBanner")}/>
                : null}

            <ConfigCard
                format="apt"
                form={aptForm}
                exists={aptExists}
                dirty={aptDirty}
                canManage={canManage}
                pending={configPending === "apt"}
                error={configErrors.apt ?? null}
                onChange={(patch) => setAptForm((current) => ({ ...current, ...patch }))}
                onSave={() => void saveConfig("apt")}
            />
            <ConfigCard
                format="rpm"
                form={rpmForm}
                exists={rpmExists}
                dirty={rpmDirty}
                canManage={canManage}
                pending={configPending === "rpm"}
                error={configErrors.rpm ?? null}
                onChange={(patch) => setRpmForm((current) => ({ ...current, ...patch }))}
                onSave={() => void saveConfig("rpm")}
            />

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <PackageIcon size={16}/>
                        <span>{t("packagesHeading")}</span>
                        <CounterLabel>{packages.length}</CounterLabel>
                    </span>
                    <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                        <Select
                            aria-label={t("formatLabel")}
                            size="small"
                            value={packageFormat}
                            onChange={(event) => setPackageFormat(
                                event.target.value === "all"
                                    ? "all"
                                    : event.target.value as RepoFormat,
                            )}
                        >
                            <Select.Option value="all">{t("formatAll")}</Select.Option>
                            <Select.Option value="apt">APT</Select.Option>
                            <Select.Option value="rpm">RPM</Select.Option>
                        </Select>
                        <Button
                            size="small"
                            variant="invisible"
                            leadingVisual={SyncIcon}
                            disabled={packagesLoading}
                            loading={packagesLoading}
                            onClick={() => void loadPackages()}
                        >
                            {t("refresh")}
                        </Button>
                    </span>
                </div>
                {visiblePackages.length === 0
                    ? (
                        <div className="gh-box-body">
                            <EmptyState
                                variant="plain"
                                icon={PackageIcon}
                                title={packages.length === 0
                                    ? t("packagesEmptyTitle")
                                    : t("packagesEmptyFilteredTitle")}
                                description={packages.length === 0
                                    ? t("packagesEmptyDesc")
                                    : t("packagesEmptyFilteredDesc")}
                            />
                        </div>
                    )
                    : (
                        <div className="gh-table-wrap">
                            <table className="gh-table" aria-label={t("packagesHeading")}>
                                <thead>
                                <tr>
                                    <th>{t("colPackage")}</th>
                                    <th>{t("colFormat")}</th>
                                    <th>{t("colVersion")}</th>
                                    <th>{t("colArch")}</th>
                                    <th>{t("colState")}</th>
                                    <th>{t("colSize")}</th>
                                    <th>{t("colCreatedAt")}</th>
                                    <th>{t("colDeleteAfter")}</th>
                                    {canManage
                                        ? <th style={{ textAlign: "right" }}>{t("colActions")}</th>
                                        : null}
                                </tr>
                                </thead>
                                <tbody>
                                {visiblePackages.map((pkg) => (
                                    <tr key={pkg.id}>
                                        <td>
                                            <div style={{ display: "grid", gap: 2, minWidth: 0 }}>
                                                <code className="gh-code">
                                                    {pkg.packageName ?? t("packageNameUnknown")}
                                                </code>
                                                <Text size="small" style={{
                                                    color: "var(--fgColor-muted)",
                                                    overflow: "hidden",
                                                    textOverflow: "ellipsis",
                                                    whiteSpace: "nowrap",
                                                    maxWidth: 320,
                                                }}>
                                                    {pkg.fileName}
                                                </Text>
                                            </div>
                                        </td>
                                        <td>
                                            <Label variant="accent">
                                                {pkg.format.toUpperCase()}
                                            </Label>
                                        </td>
                                        <td>
                                            <Text size="small">
                                                {[pkg.epoch, pkg.packageVersion, pkg.releaseTag]
                                                    .filter((part) => part !== null && part.length > 0)
                                                    .join("-") || "—"}
                                            </Text>
                                        </td>
                                        <td><Text size="small">{pkg.repoArch}</Text></td>
                                        <td>
                                            <Label variant={packageStateVariant(pkg.state)}>
                                                {packageStateLabel(pkg.state)}
                                            </Label>
                                        </td>
                                        <td>
                                            <Text size="small">
                                                {formatBytes(pkg.verifiedSize ?? pkg.size)}
                                            </Text>
                                        </td>
                                        <td>
                                            <Text size="small" style={{
                                                color: "var(--fgColor-muted)",
                                            }}>
                                                {formatDateTime(pkg.createdAt, locale)}
                                            </Text>
                                        </td>
                                        <td>
                                            <Text size="small">
                                                {pkg.deleteAfterAt
                                                    ? formatDateTime(pkg.deleteAfterAt, locale)
                                                    : "—"}
                                            </Text>
                                        </td>
                                        {canManage
                                            ? (
                                                <td style={{ textAlign: "right" }}>
                                                    {pkg.state === "verified"
                                                        ? (
                                                            <Button
                                                                size="small"
                                                                variant="danger"
                                                                leadingVisual={TrashIcon}
                                                                onClick={() => setRetireTarget(pkg)}
                                                            >
                                                                {t("retireAction")}
                                                            </Button>
                                                        )
                                                        : null}
                                                </td>
                                            )
                                            : null}
                                    </tr>
                                ))}
                                </tbody>
                            </table>
                        </div>
                    )}
            </section>

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <GitBranchIcon size={16}/>
                        <span>{t("channelsHeading")}</span>
                        <CounterLabel>{memberships.length}</CounterLabel>
                    </span>
                    {canManage
                        ? (
                            <Button
                                size="small"
                                leadingVisual={PlusIcon}
                                disabled={availablePackages.length === 0}
                                onClick={() => {
                                    setAddPackageId("");
                                    setAddOpen(true);
                                }}
                            >
                                {t("addPackage")}
                            </Button>
                        )
                        : null}
                </div>
                <div className="gh-release-publish-bar">
                    <div style={{
                        alignItems: "center",
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 8,
                    }}>
                        <Text size="small" weight="semibold">{t("channelLabel")}</Text>
                        <Select
                            aria-label={t("channelLabel")}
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
                        <Text size="small" weight="semibold">{t("formatLabel")}</Text>
                        <Select
                            aria-label={t("formatLabel")}
                            size="small"
                            value={channelFormat}
                            onChange={(event) => setChannelFormat(
                                event.target.value as RepoFormat,
                            )}
                        >
                            <Select.Option value="apt">APT</Select.Option>
                            <Select.Option value="rpm">RPM</Select.Option>
                        </Select>
                    </div>
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        {t("channelBarHint")}
                    </Text>
                </div>
                {membershipsLoading && memberships.length === 0
                    ? (
                        <div className="gh-box-body">
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                {tCommon("loading")}
                            </Text>
                        </div>
                    )
                    : memberships.length === 0
                        ? (
                            <div className="gh-box-body">
                                <EmptyState
                                    variant="plain"
                                    icon={PackageIcon}
                                    title={t("emptyChannelPackages")}
                                />
                            </div>
                        )
                        : (
                            <div className="gh-box-list">
                                {memberships.map((membership) => (
                                    <div className="gh-box-row" key={membership.id}>
                                        <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
                                            <code className="gh-code">
                                                {membership.package.packageName
                                                    ?? membership.package.fileName}
                                            </code>
                                            <span className="gh-meta-strip">
                                                <span>
                                                    {membership.package.packageVersion
                                                        ?? membership.package.fileName}
                                                </span>
                                                <span>{membership.package.repoArch}</span>
                                                <span>
                                                    {formatDateTime(membership.addedAt, locale)}
                                                </span>
                                            </span>
                                        </span>
                                        {canManage
                                            ? (
                                                <Button
                                                    size="small"
                                                    variant="danger"
                                                    leadingVisual={TrashIcon}
                                                    onClick={() => setRemoveTarget(membership)}
                                                >
                                                    {t("removePackage")}
                                                </Button>
                                            )
                                            : null}
                                    </div>
                                ))}
                            </div>
                        )}
                <div className="gh-box-footer">
                    <span style={{
                        alignItems: "center",
                        display: "inline-flex",
                        flexWrap: "wrap",
                        gap: 8,
                    }}>
                        {channelFormat === "rpm"
                            ? (
                                <>
                                    <Text size="small" weight="semibold">
                                        {t("snapshotRpmArchLabel")}
                                    </Text>
                                    <Select
                                        aria-label={t("snapshotRpmArchLabel")}
                                        size="small"
                                        value={snapshotArch}
                                        onChange={(event) => setSnapshotArch(
                                            event.target.value as RpmArch,
                                        )}
                                    >
                                        <Select.Option value="x86_64">x86_64</Select.Option>
                                        <Select.Option value="aarch64">aarch64</Select.Option>
                                    </Select>
                                </>
                            )
                            : null}
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            {t("snapshotFooterHint")}
                        </Text>
                    </span>
                    {canManage
                        ? (
                            <span style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
                                <Button
                                    size="small"
                                    leadingVisual={SyncIcon}
                                    disabled={snapshotPending}
                                    onClick={() => void triggerSnapshot("renewal")}
                                >
                                    {t("triggerRenewal")}
                                </Button>
                                <Button
                                    variant="primary"
                                    size="small"
                                    leadingVisual={ServerIcon}
                                    disabled={snapshotPending}
                                    loading={snapshotPending}
                                    onClick={() => void triggerSnapshot("rebuild")}
                                >
                                    {t("triggerSnapshot")}
                                </Button>
                            </span>
                        )
                        : null}
                </div>
            </section>

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <HistoryIcon size={16}/>
                        <span>{t("publicationsHeading")}</span>
                        <CounterLabel>{publications.length}</CounterLabel>
                    </span>
                    <Button
                        size="small"
                        variant="invisible"
                        leadingVisual={SyncIcon}
                        disabled={publicationsLoading}
                        loading={publicationsLoading}
                        onClick={() => void loadPublications()}
                    >
                        {t("refresh")}
                    </Button>
                </div>
                {publications.length === 0
                    ? (
                        <div className="gh-box-body">
                            <EmptyState
                                variant="plain"
                                icon={HistoryIcon}
                                title={t("emptyPublications")}
                                description={t("publicationsDesc")}
                            />
                        </div>
                    )
                    : (
                        <div className="gh-box-list">
                            {publications.map((publication) => (
                                <div className="gh-pub-row" key={publication.id}>
                                    <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                                        <span style={{
                                            alignItems: "center",
                                            display: "inline-flex",
                                            flexWrap: "wrap",
                                            gap: 8,
                                        }}>
                                            <Label variant="accent">
                                                {publication.format.toUpperCase()}
                                            </Label>
                                            <Text size="small" weight="semibold">
                                                {channelName(publication.channelId)}
                                            </Text>
                                            {publication.repoArch
                                                ? (
                                                    <Text size="small" style={{
                                                        color: "var(--fgColor-muted)",
                                                    }}>
                                                        {publication.repoArch}
                                                    </Text>
                                                )
                                                : null}
                                            <Text size="small" style={{
                                                color: "var(--fgColor-muted)",
                                            }}>
                                                {publicationSourceLabel(publication.source)}
                                            </Text>
                                        </span>
                                        <span className="gh-meta-strip">
                                            {publication.unsignedEntrySha256
                                                ? (
                                                    <code
                                                        className="gh-code"
                                                        title={publication.unsignedEntrySha256}
                                                    >
                                                        {publication.unsignedEntrySha256.slice(0, 14)}…
                                                        {publication.unsignedEntrySha256.slice(-8)}
                                                    </code>
                                                )
                                                : null}
                                            <span>
                                                {t("colValidUntil")}: {
                                                    publication.validUntil
                                                        ? formatDateTime(
                                                            publication.validUntil,
                                                            locale,
                                                        )
                                                        : t("none")
                                                }
                                            </span>
                                            <span>
                                                {t("colCreatedAt")}: {
                                                    formatDateTime(publication.createdAt, locale)
                                                }
                                            </span>
                                        </span>
                                    </div>
                                    <span style={{
                                        alignItems: "center",
                                        display: "flex",
                                        flexWrap: "wrap",
                                        gap: 8,
                                    }}>
                                        <Label variant={publicationStateVariant(publication.state)}>
                                            {publicationStateLabel(publication.state)}
                                        </Label>
                                        {canManage && publication.state === "awaiting_signature"
                                            ? (
                                                <>
                                                    <Button
                                                        as="a"
                                                        href={`${base}/repositories/publications/${publication.id}/unsigned`}
                                                        target="_blank"
                                                        size="small"
                                                        leadingVisual={DownloadIcon}
                                                    >
                                                        {t("downloadUnsigned")}
                                                    </Button>
                                                    <Button
                                                        size="small"
                                                        variant="primary"
                                                        leadingVisual={KeyIcon}
                                                        onClick={() => {
                                                            setSignError(null);
                                                            setSignatureFiles({
                                                                inRelease: null,
                                                                releaseGpg: null,
                                                                asc: null,
                                                            });
                                                            setSigning(publication);
                                                        }}
                                                    >
                                                        {t("submitSignatures")}
                                                    </Button>
                                                </>
                                            )
                                            : null}
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}
            </section>

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <GitBranchIcon size={16}/>
                        <span>{t("pointersHeading")}</span>
                        <CounterLabel>{pointers.length}</CounterLabel>
                    </span>
                </div>
                <div className="gh-box-body">
                    <FormControl>
                        <FormControl.Label>{t("channelLabel")}</FormControl.Label>
                        <Select
                            block
                            value={pointerChannelId}
                            onChange={(event) => setPointerChannelId(event.target.value)}
                        >
                            {channels.map((channel) => (
                                <Select.Option key={channel.id} value={channel.id}>
                                    {channel.name} ({channel.slug})
                                </Select.Option>
                            ))}
                        </Select>
                    </FormControl>
                    {originBase
                        ? (
                            <div className="gh-meta-strip">
                                <Text size="small" weight="semibold">
                                    {t("publicBaseLabel")}
                                </Text>
                                <code className="gh-code">{originBase}</code>
                            </div>
                        )
                        : null}
                </div>
                {pointers.length === 0
                    ? (
                        <div className="gh-box-body">
                            <EmptyState
                                variant="plain"
                                icon={GitBranchIcon}
                                title={t("emptyPointers")}
                            />
                        </div>
                    )
                    : (
                        <div className="gh-box-list">
                            {pointers.map((pointer) => (
                                <div
                                    className="gh-box-row"
                                    key={`${pointer.format}:${pointer.repoArchKey}`}
                                >
                                    <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
                                        <span style={{
                                            alignItems: "center",
                                            display: "inline-flex",
                                            gap: 8,
                                        }}>
                                            <Label variant="accent">
                                                {pointer.format.toUpperCase()}
                                            </Label>
                                            <Text size="small" weight="semibold">
                                                {pointer.repoArchKey === "__all__"
                                                    ? t("allArchitectures")
                                                    : pointer.repoArchKey}
                                            </Text>
                                        </span>
                                        <code
                                            className="gh-code"
                                            title={pointer.publication.id}
                                        >
                                            {pointer.publication.id.slice(0, 18)}…
                                        </code>
                                        <Text size="small" style={{
                                            color: "var(--fgColor-muted)",
                                        }}>
                                            {t("colUpdatedAt")}: {
                                                formatDateTime(pointer.updatedAt, locale)
                                            }
                                        </Text>
                                    </span>
                                    <Label variant="success">{t("stateVerified")}</Label>
                                </div>
                            ))}
                        </div>
                    )}
            </section>

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <PackageIcon size={16}/>
                        <span>{t("aptSourcesLabel")}</span>
                    </span>
                    <IconButton
                        aria-label={t("copySnippetAriaLabel")}
                        title={t("copySnippetAriaLabel")}
                        icon={CopyIcon}
                        size="small"
                        variant="invisible"
                        disabled={!aptSnippet}
                        onClick={async () => {
                            if (await copyText(aptSnippet)) {
                                showFlash(t("snippetCopiedFlash"), "success");
                            } else {
                                showFlash(tCommon("copyFailed"), "danger");
                            }
                        }}
                    />
                </div>
                <div className="gh-box-body">
                    <pre style={codeBlockStyle}>{aptSnippet || "—"}</pre>
                </div>
            </section>

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <ServerIcon size={16}/>
                        <span>{t("rpmRepoLabel")}</span>
                    </span>
                    <IconButton
                        aria-label={t("copySnippetAriaLabel")}
                        title={t("copySnippetAriaLabel")}
                        icon={CopyIcon}
                        size="small"
                        variant="invisible"
                        disabled={!rpmSnippet}
                        onClick={async () => {
                            if (await copyText(rpmSnippet)) {
                                showFlash(t("snippetCopiedFlash"), "success");
                            } else {
                                showFlash(tCommon("copyFailed"), "danger");
                            }
                        }}
                    />
                </div>
                <div className="gh-box-body">
                    <pre style={codeBlockStyle}>{rpmSnippet || "—"}</pre>
                </div>
            </section>

            {retireTarget
                ? (
                    <ConfirmDialog
                        title={t("retireDialogTitle")}
                        confirmLabel={t("retireConfirm")}
                        pending={retirePending}
                        onCancel={() => {
                            if (!retirePending) {
                                setRetireTarget(null);
                            }
                        }}
                        onConfirm={() => void retire()}
                    >
                        <Text>{t("retireDialogDesc")}</Text>
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("colPackage")}</span>
                                <span className="gh-dialog-kv-value">
                                    <code className="gh-code">{retireTarget.fileName}</code>
                                </span>
                            </div>
                        </div>
                    </ConfirmDialog>
                )
                : null}

            {removeTarget
                ? (
                    <ConfirmDialog
                        title={t("removeDialogTitle")}
                        confirmLabel={t("removeConfirm")}
                        pending={removePending}
                        onCancel={() => {
                            if (!removePending) {
                                setRemoveTarget(null);
                            }
                        }}
                        onConfirm={() => void removePackage()}
                    >
                        <Text>{t("removeDialogDesc")}</Text>
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("colPackage")}</span>
                                <span className="gh-dialog-kv-value">
                                    <code className="gh-code">
                                        {removeTarget.package.packageName
                                            ?? removeTarget.package.fileName}
                                    </code>
                                </span>
                            </div>
                        </div>
                    </ConfirmDialog>
                )
                : null}

            {addOpen
                ? (
                    <FormDialog
                        title={t("addPackageDialogTitle")}
                        subtitle={t("addPackageDialogDesc")}
                        confirmLabel={t("addPackage")}
                        width="large"
                        pending={addPending}
                        confirmDisabled={!addPackageId}
                        onCancel={() => {
                            if (!addPending) {
                                setAddOpen(false);
                            }
                        }}
                        onConfirm={() => void addPackage()}
                    >
                        <div className="gh-dialog-stack">
                            <FormControl disabled={addPending}>
                                <FormControl.Label>{t("colPackage")}</FormControl.Label>
                                <Select
                                    block
                                    value={addPackageId}
                                    onChange={(event) => setAddPackageId(event.target.value)}
                                >
                                    <Select.Option value="">{t("none")}</Select.Option>
                                    {availablePackages.map((pkg) => (
                                        <Select.Option key={pkg.id} value={pkg.id}>
                                            {pkg.packageName ?? pkg.fileName}
                                            {" · "}
                                            {pkg.packageVersion ?? pkg.fileName}
                                            {" · "}
                                            {pkg.repoArch}
                                        </Select.Option>
                                    ))}
                                </Select>
                                {availablePackages.length === 0
                                    ? (
                                        <FormControl.Caption>
                                            {t("noAvailablePackages")}
                                        </FormControl.Caption>
                                    )
                                    : null}
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {signing
                ? (
                    <FormDialog
                        title={t("signDialogTitle")}
                        subtitle={t("signDialogDesc")}
                        confirmLabel={t("submitSignatures")}
                        width="xlarge"
                        pending={signPending}
                        onCancel={() => {
                            if (!signPending) {
                                setSigning(null);
                                setSignError(null);
                            }
                        }}
                        onConfirm={() => void submitSignatures()}
                    >
                        <div className="gh-dialog-stack">
                            {signError
                                ? <Banner variant="critical" title={signError}/>
                                : null}
                            <div className="gh-dialog-summary">
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">{t("colFormat")}</span>
                                    <span className="gh-dialog-kv-value">
                                        <Label variant="accent">
                                            {signing.format.toUpperCase()}
                                        </Label>
                                    </span>
                                </div>
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">{t("channelLabel")}</span>
                                    <span className="gh-dialog-kv-value">
                                        {channelName(signing.channelId)}
                                    </span>
                                </div>
                            </div>
                            {signing.format === "apt"
                                ? (
                                    <>
                                        <FormControl disabled={signPending}>
                                            <FormControl.Label>{t("inReleaseLabel")}</FormControl.Label>
                                            <FileDropzone
                                                file={signatureFiles.inRelease}
                                                disabled={signPending}
                                                placeholder={t("inReleaseLabel")}
                                                onChange={(file) => setSignatureFiles((current) => ({
                                                    ...current,
                                                    inRelease: file,
                                                }))}
                                            />
                                        </FormControl>
                                        <FormControl disabled={signPending}>
                                            <FormControl.Label>{t("releaseGpgLabel")}</FormControl.Label>
                                            <FileDropzone
                                                file={signatureFiles.releaseGpg}
                                                disabled={signPending}
                                                placeholder={t("releaseGpgLabel")}
                                                onChange={(file) => setSignatureFiles((current) => ({
                                                    ...current,
                                                    releaseGpg: file,
                                                }))}
                                            />
                                        </FormControl>
                                    </>
                                )
                                : (
                                    <FormControl disabled={signPending}>
                                        <FormControl.Label>{t("ascSignatureLabel")}</FormControl.Label>
                                        <FileDropzone
                                            file={signatureFiles.asc}
                                            disabled={signPending}
                                            placeholder={t("ascSignatureLabel")}
                                            onChange={(file) => setSignatureFiles((current) => ({
                                                ...current,
                                                asc: file,
                                            }))}
                                        />
                                    </FormControl>
                                )}
                        </div>
                    </FormDialog>
                )
                : null}
        </div>
    );
}
