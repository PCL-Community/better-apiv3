"use client";

import { EmptyState } from "@/components/admin/empty-state";
import { FileDropzone } from "@/components/admin/file-dropzone";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { LabeledToggle } from "@/components/admin/labeled-toggle";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { fileToBase64 } from "@/lib/file";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto, TargetDto } from "@/modules/projects/schemas";
import type { VerifiedArtifactCandidate } from "@/modules/releases/service";
import type { ReleaseDto } from "@/modules/releases/schemas";
import type {
    SparkleArtifactMetadataDto,
    SparkleConfigDto,
    SparklePointerDto,
    SparklePublicationDto,
} from "@/modules/sparkle/schemas";
import {
    CopyIcon,
    DownloadIcon,
    GitBranchIcon,
    HistoryIcon,
    KeyIcon,
    PackageIcon,
    PlayIcon,
    RocketIcon,
    SyncIcon,
    ZapIcon,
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
    TextInput,
} from "@primer/react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";

type ConfigForm = {
    enabled: boolean;
    bundleIdentifier: string;
    feedTitle: string;
    feedDescription: string;
    defaultMinMacosVersion: string;
    notesMode: "inline_markdown" | "external_html";
    enclosureBaseUrl: string;
    includeMirrorsExtension: boolean;
};

type MetadataForm = {
    sparkleVersion: string;
    shortVersionString: string;
    minMacosVersion: string;
    maxMacosVersion: string;
    installationType: "application" | "package";
    criticalUpdate: boolean;
    phasedRolloutIntervalSeconds: string;
    appleTeamId: string;
};

type SignatureRequirement = {
    scheme: "ml-dsa-87" | "rsa-4096";
    keyId: string;
};

const EMPTY_METADATA: MetadataForm = {
    sparkleVersion: "",
    shortVersionString: "",
    minMacosVersion: "",
    maxMacosVersion: "",
    installationType: "application",
    criticalUpdate: false,
    phasedRolloutIntervalSeconds: "",
    appleTeamId: "",
};

function toConfigForm(config: SparkleConfigDto | null, projectName: string): ConfigForm {
    return {
        enabled: config?.enabled ?? true,
        bundleIdentifier: config?.bundleIdentifier ?? "",
        feedTitle: config?.feedTitle ?? projectName,
        feedDescription: config?.feedDescription ?? "",
        defaultMinMacosVersion: config?.defaultMinMacosVersion ?? "13.0.0",
        notesMode: config?.notesMode ?? "inline_markdown",
        enclosureBaseUrl: config?.enclosureBaseUrl ?? "",
        includeMirrorsExtension: config?.includeMirrorsExtension ?? true,
    };
}

function normalizeConfig(form: ConfigForm): ConfigForm {
    return {
        ...form,
        bundleIdentifier: form.bundleIdentifier.trim(),
        feedTitle: form.feedTitle.trim(),
        feedDescription: form.feedDescription.trim(),
        defaultMinMacosVersion: form.defaultMinMacosVersion.trim(),
        enclosureBaseUrl: form.enclosureBaseUrl.trim(),
    };
}

function configSignature(form: ConfigForm): string {
    return JSON.stringify(normalizeConfig(form));
}

function toMetadataForm(
    metadata: SparkleArtifactMetadataDto | null,
    release: ReleaseDto | undefined,
): MetadataForm {
    if (metadata) {
        return {
            sparkleVersion: metadata.sparkleVersion,
            shortVersionString: metadata.shortVersionString,
            minMacosVersion: metadata.minMacosVersion ?? "",
            maxMacosVersion: metadata.maxMacosVersion ?? "",
            installationType: metadata.installationType,
            criticalUpdate: metadata.criticalUpdate,
            phasedRolloutIntervalSeconds: metadata.phasedRolloutIntervalSeconds
                ? String(metadata.phasedRolloutIntervalSeconds)
                : "",
            appleTeamId: metadata.appleTeamId ?? "",
        };
    }
    return {
        ...EMPTY_METADATA,
        sparkleVersion: release ? String(release.versionCode) : "",
        shortVersionString: release?.version ?? "",
    };
}

function normalizeMetadata(form: MetadataForm): MetadataForm {
    return {
        ...form,
        sparkleVersion: form.sparkleVersion.trim(),
        shortVersionString: form.shortVersionString.trim(),
        minMacosVersion: form.minMacosVersion.trim(),
        maxMacosVersion: form.maxMacosVersion.trim(),
        phasedRolloutIntervalSeconds: form.phasedRolloutIntervalSeconds.trim(),
        appleTeamId: form.appleTeamId.trim(),
    };
}

function metadataSignature(form: MetadataForm): string {
    return JSON.stringify(normalizeMetadata(form));
}

function publicationStateVariant(
    state: SparklePublicationDto["state"],
): "success" | "attention" | "danger" | "secondary" {
    if (state === "verified") {
        return "success";
    }
    if (state === "awaiting_signature") {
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

export function SparkleManager(
    {
        organizationId,
        projectId,
        projectName,
        organizationSlug,
        projectSlug,
        channels,
        targets,
        releases,
        artifacts,
        initialConfig,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        projectName: string;
        organizationSlug: string;
        projectSlug: string;
        channels: ChannelDto[];
        targets: TargetDto[];
        releases: ReleaseDto[];
        artifacts: VerifiedArtifactCandidate[];
        initialConfig: SparkleConfigDto | null;
        canManage: boolean;
    },
) {
    const t = useTranslations("Sparkle");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const { showFlash } = useFlash();
    const base = `/api/v3/organizations/${organizationId}/projects/${projectId}`;
    const macosTargets = useMemo(
        () =>
            targets.filter((target) => target.platform === "macos" && target.delivery === "direct"),
        [targets],
    );
    const macosArtifacts = useMemo(
        () =>
            artifacts.filter(
                (artifact) =>
                    artifact.target.platform === "macos"
                    && artifact.target.delivery === "direct",
            ),
        [artifacts],
    );
    const [origin, setOrigin] = useState("");
    const [configExists, setConfigExists] = useState(initialConfig !== null);
    const [configBaseline, setConfigBaseline] = useState<ConfigForm>(() =>
        toConfigForm(initialConfig, projectName),
    );
    const [configForm, setConfigForm] = useState<ConfigForm>(configBaseline);
    const [configPending, setConfigPending] = useState(false);
    const [configError, setConfigError] = useState<string | null>(null);

    const [releaseId, setReleaseId] = useState("");
    const [artifactId, setArtifactId] = useState("");
    const [metadataBaseline, setMetadataBaseline] = useState<MetadataForm | null>(null);
    const [metadataForm, setMetadataForm] = useState<MetadataForm>(EMPTY_METADATA);
    const [metadataExists, setMetadataExists] = useState(false);
    const [metadataPending, setMetadataPending] = useState(false);
    const [metadataError, setMetadataError] = useState<string | null>(null);

    const [prepareChannelId, setPrepareChannelId] = useState(channels[0]?.id ?? "");
    const [prepareReleaseId, setPrepareReleaseId] = useState(releases[0]?.id ?? "");
    const [prepareTargetId, setPrepareTargetId] = useState("");
    const [preparePending, setPreparePending] = useState(false);
    const [prepareError, setPrepareError] = useState<string | null>(null);

    const [publications, setPublications] = useState<SparklePublicationDto[]>([]);
    const [publicationsLoading, setPublicationsLoading] = useState(false);
    const [signing, setSigning] = useState<SparklePublicationDto | null>(null);
    const [signatureFiles, setSignatureFiles] = useState<Record<string, File | null>>({});
    const [signPending, setSignPending] = useState(false);
    const [signError, setSignError] = useState<string | null>(null);
    const [rowPending, setRowPending] = useState<string | null>(null);

    const [pointerChannelId, setPointerChannelId] = useState(channels[0]?.id ?? "");
    const [pointers, setPointers] = useState<SparklePointerDto[]>([]);

    const releaseOptions = useMemo(() => {
        const seen = new Set<string>();
        const items: Array<{ id: string; version: string }> = [];
        for (const artifact of macosArtifacts) {
            if (!seen.has(artifact.releaseId)) {
                seen.add(artifact.releaseId);
                items.push({ id: artifact.releaseId, version: artifact.releaseVersion });
            }
        }
        return items;
    }, [macosArtifacts]);

    const artifactsForRelease = useMemo(
        () => macosArtifacts.filter((artifact) => artifact.releaseId === releaseId),
        [macosArtifacts, releaseId],
    );
    const selectedArtifact = useMemo(
        () => macosArtifacts.find((artifact) => artifact.id === artifactId) ?? null,
        [artifactId, macosArtifacts],
    );

    const configDirty = configSignature(configForm) !== configSignature(configBaseline);
    const configCanSave = configDirty || !configExists;
    const metadataDirty = metadataBaseline !== null
        && metadataSignature(metadataForm) !== metadataSignature(metadataBaseline);
    const metadataCanSave = (metadataDirty || !metadataExists)
        && metadataForm.sparkleVersion.trim().length > 0
        && metadataForm.shortVersionString.trim().length > 0;

    const channelName = useCallback(
        (id: string) => channels.find((channel) => channel.id === id)?.name ?? id,
        [channels],
    );
    const targetLabel = useCallback(
        (id: string) => {
            const target = targets.find((item) => item.id === id);
            return target
                ? `${target.platform}/${target.arch}/${target.packageFormat}`
                : t("unknownTarget");
        },
        [t, targets],
    );
    const publicationStateLabel = useCallback(
        (state: SparklePublicationDto["state"]) => {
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
    const publicationKindLabel = useCallback(
        (kind: SparklePublicationDto["kind"]) => {
            if (kind === "release") {
                return t("kindRelease");
            }
            if (kind === "pause") {
                return t("kindPause");
            }
            return t("kindRenewal");
        },
        [t],
    );

    const loadPublications = useCallback(async () => {
        setPublicationsLoading(true);
        try {
            const result = await apiFetch<{ items: SparklePublicationDto[] }>(
                `${base}/sparkle/publications`,
            );
            setPublications(result.items);
        } catch (error) {
            showFlash(localizeApiError(error, tApiErrors, t("loadFailed")), "danger");
        } finally {
            setPublicationsLoading(false);
        }
    }, [base, showFlash, t, tApiErrors]);

    const loadPointers = useCallback(async (channelId: string) => {
        if (!channelId) {
            setPointers([]);
            return;
        }
        try {
            const result = await apiFetch<{ items: SparklePointerDto[] }>(
                `${base}/sparkle/channels/${channelId}/pointers`,
            );
            setPointers(result.items);
        } catch (error) {
            setPointers([]);
            showFlash(localizeApiError(error, tApiErrors, t("loadFailed")), "danger");
        }
    }, [base, showFlash, t, tApiErrors]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            setOrigin(window.location.origin);
            void loadPublications();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [loadPublications]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            void loadPointers(pointerChannelId);
        }, 0);
        return () => window.clearTimeout(timer);
    }, [loadPointers, pointerChannelId]);

    useEffect(() => {
        if (!artifactId) {
            return;
        }
        let cancelled = false;
        void (async () => {
            try {
                const result = await apiFetch<{ metadata: SparkleArtifactMetadataDto | null }>(
                    `${base}/sparkle/artifacts/${artifactId}/metadata`,
                );
                if (cancelled) {
                    return;
                }
                const release = releases.find((item) => item.id === releaseId);
                const next = toMetadataForm(result.metadata, release);
                setMetadataExists(result.metadata !== null);
                setMetadataBaseline(next);
                setMetadataForm(next);
                setMetadataError(null);
            } catch (error) {
                if (!cancelled) {
                    setMetadataError(localizeApiError(error, tApiErrors, t("loadFailed")));
                }
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [artifactId, base, releaseId, releases, t, tApiErrors]);

    async function saveConfig() {
        if (configPending || !canManage) {
            return;
        }
        setConfigPending(true);
        setConfigError(null);
        const normalized = normalizeConfig(configForm);
        try {
            await apiFetch(`${base}/sparkle/config`, {
                method: "PUT",
                body: JSON.stringify({
                    ...normalized,
                    enclosureBaseUrl: normalized.enclosureBaseUrl || null,
                }),
            });
            setConfigBaseline(normalized);
            setConfigForm(normalized);
            setConfigExists(true);
            showFlash(t("configSavedFlash"), "success");
        } catch (error) {
            setConfigError(localizeApiError(error, tApiErrors, t("configSaveFailed")));
        } finally {
            setConfigPending(false);
        }
    }

    async function saveMetadata() {
        if (!artifactId || metadataPending || !canManage) {
            return;
        }
        setMetadataPending(true);
        setMetadataError(null);
        const normalized = normalizeMetadata(metadataForm);
        const phased = normalized.phasedRolloutIntervalSeconds;
        try {
            await apiFetch(`${base}/sparkle/artifacts/${artifactId}/metadata`, {
                method: "PUT",
                body: JSON.stringify({
                    sparkleVersion: normalized.sparkleVersion,
                    shortVersionString: normalized.shortVersionString,
                    minMacosVersion: normalized.minMacosVersion || null,
                    maxMacosVersion: normalized.maxMacosVersion || null,
                    installationType: normalized.installationType,
                    criticalUpdate: normalized.criticalUpdate,
                    phasedRolloutIntervalSeconds: phased ? Number.parseInt(phased, 10) : null,
                    appleTeamId: normalized.appleTeamId || null,
                }),
            });
            setMetadataBaseline(normalized);
            setMetadataForm(normalized);
            setMetadataExists(true);
            showFlash(t("metadataSavedFlash"), "success");
        } catch (error) {
            setMetadataError(localizeApiError(error, tApiErrors, t("metadataSaveFailed")));
        } finally {
            setMetadataPending(false);
        }
    }

    async function prepare() {
        if (preparePending || !prepareChannelId || !prepareReleaseId) {
            return;
        }
        setPreparePending(true);
        setPrepareError(null);
        try {
            await apiFetch(`${base}/sparkle/preparations`, {
                method: "POST",
                body: JSON.stringify({
                    channelId: prepareChannelId,
                    releaseId: prepareReleaseId,
                    ...(prepareTargetId ? { targetId: prepareTargetId } : {}),
                }),
            });
            showFlash(t("prepareFlash"), "success");
            await loadPublications();
        } catch (error) {
            setPrepareError(localizeApiError(error, tApiErrors, t("prepareFailed")));
        } finally {
            setPreparePending(false);
        }
    }

    async function preparePause() {
        if (preparePending || !prepareChannelId) {
            return;
        }
        setPreparePending(true);
        setPrepareError(null);
        try {
            await apiFetch(`${base}/sparkle/channels/${prepareChannelId}/pause-preparations`, {
                method: "POST",
                body: JSON.stringify(prepareTargetId ? { targetId: prepareTargetId } : {}),
            });
            showFlash(t("pauseFlash"), "success");
            await loadPublications();
        } catch (error) {
            setPrepareError(localizeApiError(error, tApiErrors, t("pauseFailed")));
        } finally {
            setPreparePending(false);
        }
    }

    async function activate(publication: SparklePublicationDto) {
        if (rowPending) {
            return;
        }
        setRowPending(publication.id);
        try {
            await apiFetch(`${base}/sparkle/publications/${publication.id}/activate`, {
                method: "POST",
            });
            showFlash(t("activateFlash"), "success");
            await Promise.all([loadPublications(), loadPointers(pointerChannelId)]);
        } catch (error) {
            showFlash(localizeApiError(error, tApiErrors, t("activateFailed")), "danger");
        } finally {
            setRowPending(null);
        }
    }

    async function renew(publication: SparklePublicationDto) {
        if (rowPending) {
            return;
        }
        setRowPending(publication.id);
        try {
            await apiFetch(`${base}/sparkle/publications/${publication.id}/renewals`, {
                method: "POST",
            });
            showFlash(t("renewFlash"), "success");
            await loadPublications();
        } catch (error) {
            showFlash(localizeApiError(error, tApiErrors, t("renewFailed")), "danger");
        } finally {
            setRowPending(null);
        }
    }

    const requirements: SignatureRequirement[] = useMemo(() => {
        const policy = signing?.signaturePolicy as {
            required?: SignatureRequirement[]
        } | undefined;
        return policy?.required ?? [];
    }, [signing]);

    async function submitSignatures() {
        if (!signing || signPending) {
            return;
        }
        setSignPending(true);
        setSignError(null);
        try {
            const signatures = [];
            for (const requirement of requirements) {
                const file = signatureFiles[`${requirement.scheme}:${requirement.keyId}`];
                if (!file) {
                    throw new Error(t("signatureRequired"));
                }
                signatures.push({
                    scheme: requirement.scheme,
                    keyId: requirement.keyId,
                    signature: await fileToBase64(file),
                });
            }
            await apiFetch(`${base}/sparkle/publications/${signing.id}/signatures`, {
                method: "POST",
                body: JSON.stringify({ signatures }),
            });
            showFlash(t("signaturesSubmittedFlash"), "success");
            setSigning(null);
            setSignatureFiles({});
            await Promise.all([loadPublications(), loadPointers(pointerChannelId)]);
        } catch (error) {
            setSignError(localizeApiError(error, tApiErrors, t("signaturesFailed")));
        } finally {
            setSignPending(false);
        }
    }

    const originBase = origin
        ? `${origin}/v3/${organizationSlug}/${projectSlug}`
        : "";
    const selectedPointerChannel = channels.find((channel) => channel.id === pointerChannelId);
    const appcastUrl = originBase && selectedPointerChannel
        ? `${originBase}/sparkle/${selectedPointerChannel.slug}/appcast.xml`
        : "";
    const currentPublicationIds = new Set(pointers.map((pointer) => pointer.publicationId));

    return (
        <div style={{ display: "grid", gap: 16 }}>
            {!canManage
                ? <Banner variant="info" title={t("readOnlyBanner")}/>
                : null}

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <ZapIcon size={16}/>
                        <span>{t("configHeading")}</span>
                    </span>
                    <Label variant={!configExists
                        ? "secondary"
                        : configForm.enabled
                            ? "success"
                            : "secondary"}>
                        {!configExists
                            ? t("statusNotConfigured")
                            : configForm.enabled
                                ? t("statusEnabled")
                                : t("statusDisabled")}
                    </Label>
                </div>
                <div className="gh-box-body">
                    {!configExists
                        ? <Banner variant="info" title={t("noConfig")}/>
                        : null}
                    {configError
                        ? <Banner variant="critical" title={configError}/>
                        : null}
                    <div style={{
                        alignItems: "center",
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 12,
                        justifyContent: "space-between",
                    }}>
                        <span style={{ display: "grid", gap: 2 }}>
                            <Text weight="semibold" size="small">{t("enabledLabel")}</Text>
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                {t("enabledCaption")}
                            </Text>
                        </span>
                        <LabeledToggle
                            id="sparkle-enabled"
                            label={t("enabledLabel")}
                            checked={configForm.enabled}
                            disabled={!canManage || configPending}
                            onChange={(checked) => setConfigForm((current) => ({
                                ...current,
                                enabled: checked,
                            }))}
                        />
                    </div>
                    <FormControl disabled={!canManage || configPending}>
                        <FormControl.Label>{t("bundleIdentifierLabel")}</FormControl.Label>
                        <TextInput
                            block
                            value={configForm.bundleIdentifier}
                            placeholder="com.example.app"
                            onChange={(event) => setConfigForm((current) => ({
                                ...current,
                                bundleIdentifier: event.target.value,
                            }))}
                        />
                        <FormControl.Caption>
                            {t("bundleIdentifierCaption")}
                        </FormControl.Caption>
                    </FormControl>
                    <FormControl disabled={!canManage || configPending}>
                        <FormControl.Label>{t("feedTitleLabel")}</FormControl.Label>
                        <TextInput
                            block
                            value={configForm.feedTitle}
                            onChange={(event) => setConfigForm((current) => ({
                                ...current,
                                feedTitle: event.target.value,
                            }))}
                        />
                    </FormControl>
                    <FormControl disabled={!canManage || configPending}>
                        <FormControl.Label>{t("feedDescriptionLabel")}</FormControl.Label>
                        <TextInput
                            block
                            value={configForm.feedDescription}
                            onChange={(event) => setConfigForm((current) => ({
                                ...current,
                                feedDescription: event.target.value,
                            }))}
                        />
                    </FormControl>
                    <div style={{
                        display: "grid",
                        gap: 16,
                        gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                    }}>
                        <FormControl disabled={!canManage || configPending}>
                            <FormControl.Label>
                                {t("defaultMinMacosVersionLabel")}
                            </FormControl.Label>
                            <TextInput
                                block
                                value={configForm.defaultMinMacosVersion}
                                placeholder="13.0.0"
                                onChange={(event) => setConfigForm((current) => ({
                                    ...current,
                                    defaultMinMacosVersion: event.target.value,
                                }))}
                            />
                        </FormControl>
                        <FormControl disabled={!canManage || configPending}>
                            <FormControl.Label>{t("notesModeLabel")}</FormControl.Label>
                            <Select
                                block
                                value={configForm.notesMode}
                                onChange={(event) => setConfigForm((current) => ({
                                    ...current,
                                    notesMode: event.target.value as ConfigForm["notesMode"],
                                }))}
                            >
                                <Select.Option value="inline_markdown">
                                    {t("notesInlineMarkdown")}
                                </Select.Option>
                                <Select.Option value="external_html">
                                    {t("notesExternalHtml")}
                                </Select.Option>
                            </Select>
                        </FormControl>
                    </div>
                    <FormControl disabled={!canManage || configPending}>
                        <FormControl.Label>{t("enclosureBaseUrlLabel")}</FormControl.Label>
                        <TextInput
                            block
                            value={configForm.enclosureBaseUrl}
                            placeholder="https://dl.example.org"
                            onChange={(event) => setConfigForm((current) => ({
                                ...current,
                                enclosureBaseUrl: event.target.value,
                            }))}
                        />
                        <FormControl.Caption>
                            {t("enclosureBaseUrlCaption")}
                        </FormControl.Caption>
                    </FormControl>
                    <div style={{
                        alignItems: "center",
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 12,
                        justifyContent: "space-between",
                    }}>
                        <Text size="small">{t("includeMirrorsLabel")}</Text>
                        <LabeledToggle
                            id="sparkle-include-mirrors"
                            label={t("includeMirrorsLabel")}
                            checked={configForm.includeMirrorsExtension}
                            disabled={!canManage || configPending}
                            onChange={(checked) => setConfigForm((current) => ({
                                ...current,
                                includeMirrorsExtension: checked,
                            }))}
                        />
                    </div>
                </div>
                <div className="gh-box-footer">
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        {configDirty || !configExists ? t("saveHintDirty") : t("saveHintClean")}
                    </Text>
                    {canManage
                        ? (
                            <Button
                                variant="primary"
                                size="small"
                                disabled={!configCanSave || configPending}
                                loading={configPending}
                                onClick={() => void saveConfig()}
                            >
                                {t("saveConfig")}
                            </Button>
                        )
                        : null}
                </div>
            </section>

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <PackageIcon size={16}/>
                        <span>{t("artifactHeading")}</span>
                    </span>
                    {artifactId
                        ? (
                            <Label variant={metadataExists ? "success" : "secondary"}>
                                {metadataExists
                                    ? t("metadataConfigured")
                                    : t("metadataNotConfigured")}
                            </Label>
                        )
                        : null}
                </div>
                {macosArtifacts.length === 0
                    ? (
                        <div className="gh-box-body">
                            <EmptyState
                                variant="plain"
                                icon={PackageIcon}
                                title={t("noMacosArtifacts")}
                            />
                        </div>
                    )
                    : (
                        <>
                            <div className="gh-box-body">
                                {metadataError
                                    ? <Banner variant="critical" title={metadataError}/>
                                    : null}
                                <div style={{
                                    display: "grid",
                                    gap: 16,
                                    gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                                }}>
                                    <FormControl disabled={!canManage || metadataPending}>
                                        <FormControl.Label>{t("releaseLabel")}</FormControl.Label>
                                        <Select
                                            block
                                            value={releaseId}
                                            onChange={(event) => {
                                                setReleaseId(event.target.value);
                                                setArtifactId("");
                                                setMetadataBaseline(null);
                                                setMetadataForm(EMPTY_METADATA);
                                                setMetadataExists(false);
                                            }}
                                        >
                                            <Select.Option value="">
                                                {t("selectRelease")}
                                            </Select.Option>
                                            {releaseOptions.map((release) => (
                                                <Select.Option key={release.id} value={release.id}>
                                                    {release.version}
                                                </Select.Option>
                                            ))}
                                        </Select>
                                    </FormControl>
                                    <FormControl disabled={!canManage || metadataPending || !releaseId}>
                                        <FormControl.Label>{t("artifactLabel")}</FormControl.Label>
                                        <Select
                                            block
                                            value={artifactId}
                                            onChange={(event) => {
                                                setArtifactId(event.target.value);
                                                setMetadataBaseline(null);
                                                setMetadataForm(EMPTY_METADATA);
                                                setMetadataExists(false);
                                            }}
                                        >
                                            <Select.Option value="">
                                                {t("selectArtifact")}
                                            </Select.Option>
                                            {artifactsForRelease.map((artifact) => (
                                                <Select.Option key={artifact.id} value={artifact.id}>
                                                    {artifact.fileName}
                                                </Select.Option>
                                            ))}
                                        </Select>
                                    </FormControl>
                                </div>
                                {!artifactId
                                    ? (
                                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                            {t("metadataSelectHint")}
                                        </Text>
                                    )
                                    : null}
                                {selectedArtifact
                                    ? (
                                        <div className="gh-meta-strip">
                                            <code className="gh-code" title={selectedArtifact.fileName}>
                                                {selectedArtifact.fileName}
                                            </code>
                                            <span>{targetLabel(selectedArtifact.targetId)}</span>
                                            <span>{formatBytes(selectedArtifact.size)}</span>
                                            <code className="gh-code" title={selectedArtifact.sha256}>
                                                {selectedArtifact.sha256.slice(0, 14)}…
                                            </code>
                                        </div>
                                    )
                                    : null}
                                {artifactId
                                    ? (
                                        <>
                                            <div style={{
                                                display: "grid",
                                                gap: 16,
                                                gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                                            }}>
                                                <FormControl disabled={!canManage || metadataPending}>
                                                    <FormControl.Label>
                                                        {t("metadataVersionLabel")}
                                                    </FormControl.Label>
                                                    <TextInput
                                                        block
                                                        value={metadataForm.sparkleVersion}
                                                        onChange={(event) =>
                                                            setMetadataForm((current) => ({
                                                                ...current,
                                                                sparkleVersion: event.target.value,
                                                            }))}
                                                    />
                                                </FormControl>
                                                <FormControl disabled={!canManage || metadataPending}>
                                                    <FormControl.Label>
                                                        {t("metadataShortVersionLabel")}
                                                    </FormControl.Label>
                                                    <TextInput
                                                        block
                                                        value={metadataForm.shortVersionString}
                                                        onChange={(event) =>
                                                            setMetadataForm((current) => ({
                                                                ...current,
                                                                shortVersionString: event.target.value,
                                                            }))}
                                                    />
                                                </FormControl>
                                                <FormControl disabled={!canManage || metadataPending}>
                                                    <FormControl.Label>
                                                        {t("metadataMinMacosLabel")}
                                                    </FormControl.Label>
                                                    <TextInput
                                                        block
                                                        value={metadataForm.minMacosVersion}
                                                        placeholder="13.0.0"
                                                        onChange={(event) =>
                                                            setMetadataForm((current) => ({
                                                                ...current,
                                                                minMacosVersion: event.target.value,
                                                            }))}
                                                    />
                                                </FormControl>
                                                <FormControl disabled={!canManage || metadataPending}>
                                                    <FormControl.Label>
                                                        {t("metadataMaxMacosLabel")}
                                                    </FormControl.Label>
                                                    <TextInput
                                                        block
                                                        value={metadataForm.maxMacosVersion}
                                                        onChange={(event) =>
                                                            setMetadataForm((current) => ({
                                                                ...current,
                                                                maxMacosVersion: event.target.value,
                                                            }))}
                                                    />
                                                </FormControl>
                                                <FormControl disabled={!canManage || metadataPending}>
                                                    <FormControl.Label>
                                                        {t("metadataInstallationTypeLabel")}
                                                    </FormControl.Label>
                                                    <Select
                                                        block
                                                        value={metadataForm.installationType}
                                                        onChange={(event) =>
                                                            setMetadataForm((current) => ({
                                                                ...current,
                                                                installationType: event.target
                                                                    .value as MetadataForm["installationType"],
                                                            }))}
                                                    >
                                                        <Select.Option value="application">
                                                            {t("installationApplication")}
                                                        </Select.Option>
                                                        <Select.Option value="package">
                                                            {t("installationPackage")}
                                                        </Select.Option>
                                                    </Select>
                                                </FormControl>
                                                <FormControl disabled={!canManage || metadataPending}>
                                                    <FormControl.Label>
                                                        {t("metadataPhasedRolloutLabel")}
                                                    </FormControl.Label>
                                                    <TextInput
                                                        block
                                                        inputMode="numeric"
                                                        value={metadataForm.phasedRolloutIntervalSeconds}
                                                        onChange={(event) =>
                                                            setMetadataForm((current) => ({
                                                                ...current,
                                                                phasedRolloutIntervalSeconds:
                                                                    event.target.value,
                                                            }))}
                                                    />
                                                </FormControl>
                                                <FormControl disabled={!canManage || metadataPending}>
                                                    <FormControl.Label>
                                                        {t("metadataAppleTeamIdLabel")}
                                                    </FormControl.Label>
                                                    <TextInput
                                                        block
                                                        value={metadataForm.appleTeamId}
                                                        placeholder="ABCDE12345"
                                                        onChange={(event) =>
                                                            setMetadataForm((current) => ({
                                                                ...current,
                                                                appleTeamId: event.target.value,
                                                            }))}
                                                    />
                                                </FormControl>
                                                <div style={{
                                                    alignItems: "center",
                                                    display: "flex",
                                                    gap: 12,
                                                    justifyContent: "space-between",
                                                }}>
                                                    <Text size="small">
                                                        {t("metadataCriticalLabel")}
                                                    </Text>
                                                    <LabeledToggle
                                                        id="sparkle-critical-update"
                                                        label={t("metadataCriticalLabel")}
                                                        checked={metadataForm.criticalUpdate}
                                                        disabled={!canManage || metadataPending}
                                                        onChange={(checked) =>
                                                            setMetadataForm((current) => ({
                                                                ...current,
                                                                criticalUpdate: checked,
                                                            }))}
                                                    />
                                                </div>
                                            </div>
                                        </>
                                    )
                                    : null}
                            </div>
                            {artifactId
                                ? (
                                    <div className="gh-box-footer">
                                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                            {metadataDirty || !metadataExists
                                                ? t("saveHintDirty")
                                                : t("saveHintClean")}
                                        </Text>
                                        {canManage
                                            ? (
                                                <Button
                                                    variant="primary"
                                                    size="small"
                                                    disabled={!metadataCanSave || metadataPending}
                                                    loading={metadataPending}
                                                    onClick={() => void saveMetadata()}
                                                >
                                                    {t("saveMetadata")}
                                                </Button>
                                            )
                                            : null}
                                    </div>
                                )
                                : null}
                        </>
                    )}
            </section>

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <RocketIcon size={16}/>
                        <span>{t("prepareHeading")}</span>
                    </span>
                </div>
                <div className="gh-box-body">
                    {prepareError
                        ? <Banner variant="critical" title={prepareError}/>
                        : null}
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        {t("prepareDesc")}
                    </Text>
                    <div style={{
                        display: "grid",
                        gap: 16,
                        gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                    }}>
                        <FormControl disabled={!canManage || preparePending}>
                            <FormControl.Label>{t("channelLabel")}</FormControl.Label>
                            <Select
                                block
                                value={prepareChannelId}
                                onChange={(event) => setPrepareChannelId(event.target.value)}
                            >
                                {channels.map((channel) => (
                                    <Select.Option key={channel.id} value={channel.id}>
                                        {channel.name}
                                    </Select.Option>
                                ))}
                            </Select>
                        </FormControl>
                        <FormControl disabled={!canManage || preparePending}>
                            <FormControl.Label>{t("releaseLabel")}</FormControl.Label>
                            <Select
                                block
                                value={prepareReleaseId}
                                onChange={(event) => setPrepareReleaseId(event.target.value)}
                            >
                                <Select.Option value="">{t("selectRelease")}</Select.Option>
                                {releases.map((release) => (
                                    <Select.Option key={release.id} value={release.id}>
                                        {release.version}
                                    </Select.Option>
                                ))}
                            </Select>
                        </FormControl>
                        <FormControl disabled={!canManage || preparePending}>
                            <FormControl.Label>{t("prepareTargetLabel")}</FormControl.Label>
                            <Select
                                block
                                value={prepareTargetId}
                                onChange={(event) => setPrepareTargetId(event.target.value)}
                            >
                                <Select.Option value="">{t("prepareTargetAuto")}</Select.Option>
                                {macosTargets.map((target) => (
                                    <Select.Option key={target.id} value={target.id}>
                                        {target.arch} / {target.packageFormat}
                                    </Select.Option>
                                ))}
                            </Select>
                        </FormControl>
                    </div>
                </div>
                <div className="gh-box-footer">
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        {t("prepareFooterHint")}
                    </Text>
                    {canManage
                        ? (
                            <span style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
                                <Button
                                    size="small"
                                    leadingVisual={SyncIcon}
                                    disabled={preparePending || !prepareChannelId}
                                    onClick={() => void preparePause()}
                                >
                                    {t("pauseButton")}
                                </Button>
                                <Button
                                    variant="primary"
                                    size="small"
                                    leadingVisual={RocketIcon}
                                    disabled={preparePending
                                        || !prepareChannelId
                                        || !prepareReleaseId
                                        || macosArtifacts.length === 0}
                                    loading={preparePending}
                                    onClick={() => void prepare()}
                                >
                                    {t("prepareButton")}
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
                            {publications.map((publication) => {
                                const isCurrent = publication.channelId === pointerChannelId
                                    && currentPublicationIds.has(publication.id);
                                return (
                                    <div className="gh-pub-row" key={publication.id}>
                                        <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                                            <span style={{
                                                alignItems: "center",
                                                display: "inline-flex",
                                                flexWrap: "wrap",
                                                gap: 8,
                                            }}>
                                                <Label variant="accent">
                                                    {publicationKindLabel(publication.kind)}
                                                </Label>
                                                <Text size="small" weight="semibold">
                                                    {channelName(publication.channelId)}
                                                </Text>
                                                <Text size="small" style={{
                                                    color: "var(--fgColor-muted)",
                                                }}>
                                                    {targetLabel(publication.targetId)}
                                                </Text>
                                                {isCurrent
                                                    ? (
                                                        <Label variant="success">
                                                            {t("currentPointer")}
                                                        </Label>
                                                    )
                                                    : null}
                                            </span>
                                            <span className="gh-meta-strip">
                                                <code className="gh-code" title={publication.sha256}>
                                                    {publication.sha256.slice(0, 14)}…
                                                    {publication.sha256.slice(-8)}
                                                </code>
                                                <span>
                                                    {t("colExpiresAt")}: {
                                                        formatDateTime(publication.expiresAt, locale)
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
                                                            href={`${base}/sparkle/publications/${publication.id}/content`}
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
                                                                setSignatureFiles({});
                                                                setSigning(publication);
                                                            }}
                                                        >
                                                            {t("submitSignatures")}
                                                        </Button>
                                                    </>
                                                )
                                                : null}
                                            {canManage && publication.state === "verified"
                                                ? (
                                                    <>
                                                        {!isCurrent
                                                            ? (
                                                                <Button
                                                                    size="small"
                                                                    variant="primary"
                                                                    leadingVisual={PlayIcon}
                                                                    disabled={rowPending
                                                                        === publication.id}
                                                                    onClick={() => void activate(
                                                                        publication)}
                                                                >
                                                                    {t("activate")}
                                                                </Button>
                                                            )
                                                            : null}
                                                        <Button
                                                            size="small"
                                                            leadingVisual={SyncIcon}
                                                            disabled={rowPending
                                                                === publication.id}
                                                            onClick={() => void renew(publication)}
                                                        >
                                                            {t("renew")}
                                                        </Button>
                                                    </>
                                                )
                                                : null}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    )}
            </section>

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <GitBranchIcon size={16}/>
                        <span>{t("pointersHeading")}</span>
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
                                    {channel.name}
                                </Select.Option>
                            ))}
                        </Select>
                    </FormControl>
                    {appcastUrl
                        ? (
                            <FormControl>
                                <FormControl.Label>{t("publicAppcastLabel")}</FormControl.Label>
                                <div className="gh-meta-strip">
                                    <code className="gh-code" title={appcastUrl}>
                                        {appcastUrl}
                                    </code>
                                    <IconButton
                                        aria-label={t("copyUrlAriaLabel")}
                                        title={t("copyUrlAriaLabel")}
                                        icon={CopyIcon}
                                        size="small"
                                        variant="invisible"
                                        onClick={async () => {
                                            if (await copyText(appcastUrl)) {
                                                showFlash(t("urlCopiedFlash"), "success");
                                            } else {
                                                showFlash(tCommon("copyFailed"), "danger");
                                            }
                                        }}
                                    />
                                </div>
                            </FormControl>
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
                                <div className="gh-box-row" key={pointer.targetId}>
                                    <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
                                        <Text size="small" weight="semibold">
                                            {targetLabel(pointer.targetId)}
                                        </Text>
                                        <code
                                            className="gh-code"
                                            title={pointer.publication.sha256}
                                        >
                                            {pointer.publication.sha256.slice(0, 16)}…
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
                                setSignatureFiles({});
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
                                    <span className="gh-dialog-kv-label">{t("colKind")}</span>
                                    <span className="gh-dialog-kv-value">
                                        {publicationKindLabel(signing.kind)}
                                    </span>
                                </div>
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">{t("colSha256")}</span>
                                    <span className="gh-dialog-kv-value">
                                        <code className="gh-code">{signing.sha256}</code>
                                    </span>
                                </div>
                            </div>
                            {requirements.map((requirement) => {
                                const key = `${requirement.scheme}:${requirement.keyId}`;
                                return (
                                    <FormControl key={key} disabled={signPending}>
                                        <FormControl.Label>
                                            {requirement.scheme} · {requirement.keyId}
                                        </FormControl.Label>
                                        <FileDropzone
                                            file={signatureFiles[key] ?? null}
                                            disabled={signPending}
                                            placeholder={t("signatureFileLabel")}
                                            onChange={(file) => setSignatureFiles((current) => ({
                                                ...current,
                                                [key]: file,
                                            }))}
                                        />
                                    </FormControl>
                                );
                            })}
                        </div>
                    </FormDialog>
                )
                : null}
        </div>
    );
}
