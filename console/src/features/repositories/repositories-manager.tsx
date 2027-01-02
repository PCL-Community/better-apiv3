import { FilterBar } from "@/components/filter-bar";
import { CodeIcon, GearIcon, SyncIcon } from "@primer/octicons-react";
import { Banner, Button, Dialog, IconButton, Label } from "@primer/react";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useLocale, useNow, useTranslations } from "use-intl";

import { CopyButton } from "@/components/copy-button";
import { EmptyState } from "@/components/empty-state";
import { PageTabs } from "@/components/page-tabs";
import Link from "@/components/router-link";
import type { ProjectRepoConfigDto } from "@/features/distribution/queries";
import type { ChannelDto, ProjectScope } from "@/features/projects/queries";
import { formatDateTime } from "@/lib/format";

import { repositorySource } from "./client-config";
import { repositoryPointers, type ChannelRepoPointerDto } from "./queries";
import styles from "./repositories.module.css";
import { RepositoryPackages } from "./repository-packages";
import {
    ChannelSelect,
    useRepositoryNavigation,
    useRepositoryResult,
    type RepoFormat,
    type RepositoryNavigation,
} from "./repository-ui";
import { Snapshots } from "./snapshots";

type Delivery = Record<string, "profile" | "channel" | "ready">;

const tabs = ["overview", "packages", "snapshots"] as const;

export function RepositoriesManager({
    organizationId,
    projectId,
    publicBase,
    channels,
    initialConfigs,
    canManage,
    format,
    delivery,
    owner,
}: {
    organizationId: string;
    projectId: string;
    publicBase: string;
    delivery: Delivery;
    owner: boolean;
    channels: ChannelDto[];
    initialConfigs: ProjectRepoConfigDto[];
    canManage: boolean;
    format: RepoFormat;
}) {
    const t = useTranslations("Repositories");
    const nav = useRepositoryNavigation(channels, format);
    const clientButton = useRef<HTMLButtonElement>(null);
    const [clientConfig, setClientConfig] = useState(false);
    const scope = { orgId: organizationId, projectId };
    const channel = nav.channel ?? channels[0];
    const source = initialConfigs.find((item) => item.format === format);
    const name = format.toUpperCase();
    const settings = nav.settingsHref();
    const shared = { scope, channels, nav };

    return (
        <div className={`gh-page-sections ${styles.page}`}>
            <div className={`gh-tabs-toolbar ${styles.toolbar}`}>
                <PageTabs
                    label={t("views")}
                    items={tabs.map((tab) => ({
                        id: tab,
                        label: t(tab),
                        active: tab === nav.tab,
                        href: nav.href(tab),
                    }))}
                />
                <div className={styles.actions}>
                    {source?.enabled && channel && (
                        <Button
                            ref={clientButton}
                            leadingVisual={CodeIcon}
                            onClick={() => setClientConfig(true)}
                        >
                            {t("clientConfigHeading")}
                        </Button>
                    )}
                    {(source || (canManage && nav.tab !== "overview")) && (
                        <Button
                            as={Link}
                            href={settings}
                            leadingVisual={GearIcon}
                        >
                            {t("sourceSettings", { format: name })}
                        </Button>
                    )}
                </div>
            </div>
            {nav.tab === "overview"
                && (source ? (
                    <>
                        <section
                            className="gh-section"
                            aria-labelledby="repository-details-heading"
                        >
                            <header className="gh-section-header">
                                <div className="gh-row-actions">
                                    <h2
                                        className="gh-section-title"
                                        id="repository-details-heading"
                                    >
                                        {t("repoDetails")}
                                    </h2>
                                    <Label variant={source.enabled ? "success" : "secondary"}>
                                        {t(source.enabled ? "statusEnabled" : "statusDisabled")}
                                    </Label>
                                </div>
                            </header>
                            <dl className={styles.repositoryDetails}>
                                <dt>{t("namesSummary")}</dt>
                                <dd className="gh-row-actions">
                                    {source.allowedPackageNames.map((name) => (
                                        <code
                                            key={name}
                                            className="gh-code"
                                        >
                                            {name}
                                        </code>
                                    ))}
                                </dd>
                                <dt>{t("retentionTitle")}</dt>
                                <dd>
                                    {t("retentionSummary", {
                                        days: source.retentionDays,
                                        versions: source.maxVersionsPerChannel,
                                    })}
                                </dd>
                            </dl>
                        </section>
                        {channel ? (
                            <ActiveSnapshots
                                configs={initialConfigs}
                                scope={scope}
                                channel={channel}
                                channels={channels}
                                nav={nav}
                                owner={owner}
                                delivery={delivery[channel.id]}
                                projectPath={`/admin/organizations/${organizationId}/projects/${projectId}`}
                            />
                        ) : (
                            <Banner
                                variant="info"
                                title={t("noChannels")}
                            />
                        )}
                    </>
                ) : (
                    <EmptyState
                        title={t("emptySource", { format: name })}
                        description={t(format === "apt" ? "aptDesc" : "rpmDesc")}
                    >
                        {canManage && (
                            <Button
                                as={Link}
                                variant="primary"
                                href={settings}
                            >
                                {t("configureFormat", { format: name })}
                            </Button>
                        )}
                    </EmptyState>
                ))}
            {nav.tab === "packages" && <RepositoryPackages {...shared} />}
            {nav.tab === "snapshots" && <Snapshots {...shared} />}
            {clientConfig && source && channel && (
                <ClientConfig
                    publicBase={publicBase}
                    channels={channels}
                    initialChannel={channel}
                    config={source}
                    scope={scope}
                    close={() => {
                        setClientConfig(false);
                        requestAnimationFrame(() => clientButton.current?.focus());
                    }}
                />
            )}
        </div>
    );
}

function useChannelSnapshots(scope: ProjectScope, channelId: string) {
    const list = useRepositoryResult(useQuery(repositoryPointers(scope, channelId)));
    const now = useNow({ updateInterval: 30000 }).getTime();
    return { ...list, now };
}

function unavailable(
    item: ChannelRepoPointerDto,
    config: ProjectRepoConfigDto | undefined,
    now: number,
) {
    if (!config?.enabled) {
        return "statusDisabled";
    }
    if (item.publication.state !== "verified") {
        return "inactive";
    }
    if (item.publication.validUntil && Date.parse(item.publication.validUntil) <= now) {
        return "expired";
    }
    if (item.format === "apt" && item.aptComponent !== config.aptComponent) {
        return "componentChanged";
    }
    return null;
}

function ActiveSnapshots({
    scope,
    channel,
    channels,
    configs,
    nav,
    delivery,
    owner,
    projectPath,
}: {
    delivery?: Delivery[string];
    owner: boolean;
    projectPath: string;
    scope: ProjectScope;
    channel: ChannelDto;
    channels: ChannelDto[];
    configs: ProjectRepoConfigDto[];
    nav: RepositoryNavigation;
}) {
    const t = useTranslations("Repositories");
    const common = useTranslations("Common");
    const locale = useLocale();
    const { items, loading, refresh, error, now } = useChannelSnapshots(scope, channel.id);
    const enabled = configs.some((item) => item.format === nav.format && item.enabled);
    const needsSetup = enabled && delivery && delivery !== "ready";
    const action = delivery === "profile" ? "source" : "channel";
    const help = enabled
        ? needsSetup
            ? owner
                ? t(action === "source" ? "profileHint" : "deliveryHint", {
                      name: action === "source" ? channel.slug : channel.name,
                      format: nav.format.toUpperCase(),
                      package: nav.format === "apt" ? "deb" : "rpm",
                  })
                : t("askOwner", { name: channel.name, format: nav.format.toUpperCase() })
            : t("pointersDesc")
        : t("statusDisabled");
    const available: ChannelRepoPointerDto[] = [];
    const warnings = [];
    for (const item of items.filter((item) => item.format === nav.format)) {
        const reason = unavailable(
            item,
            configs.find((c) => c.format === item.format),
            now,
        );
        if (reason) {
            warnings.push({ item, reason } as const);
        } else {
            available.push(item);
        }
    }
    return (
        <section
            className="gh-section"
            aria-labelledby="active-snapshots-heading"
        >
            <div className="gh-section-header">
                <h2
                    className="gh-section-title"
                    id="active-snapshots-heading"
                >
                    {t("pointersHeading")}
                </h2>
                <div className={styles.row}>
                    <FilterBar
                        resetKey={nav.params.toString()}
                        label={t("channelLabel")}
                        fields={[
                            {
                                key: "channel",
                                label: t("channelLabel"),
                                required: true,
                                options: channels.map(({ id, name }) => ({
                                    value: id,
                                    label: name,
                                })),
                            },
                        ]}
                        values={{ channel: channel.id }}
                        onSearch={nav.update}
                    />
                    <IconButton
                        variant="invisible"
                        icon={SyncIcon}
                        aria-label={t("refresh")}
                        disabled={loading}
                        onClick={refresh}
                    />
                </div>
            </div>
            {warnings.map(({ item, reason }) => (
                <Banner
                    key={item.publicationId}
                    variant="warning"
                    title={`${item.format.toUpperCase()} #${item.publication.publicationSequence} (${t(
                        reason,
                    )})`}
                    description={
                        <Link href={nav.href("snapshots", { channel: channel.id })}>
                            {t("publicationsHeading")}
                        </Link>
                    }
                />
            ))}
            {error ? (
                <Banner
                    variant="critical"
                    title={error}
                />
            ) : !available.length && warnings.length ? null : available.length ? (
                <div className="gh-box gh-box-list">
                    {available.map((item) => (
                        <div
                            key={item.publicationId}
                            className="gh-box-row"
                        >
                            <div className={styles.sourceInfo}>
                                <div className={styles.row}>
                                    <strong>
                                        {item.format.toUpperCase()} #
                                        {item.publication.publicationSequence}
                                    </strong>
                                    <Label variant="success">{t("stateVerified")}</Label>
                                </div>
                                <div className="gh-meta-strip">
                                    <span>
                                        {item.repoArchKey === "__all__"
                                            ? t("allArchitectures")
                                            : item.repoArchKey}
                                    </span>
                                    <code title={item.publicationId}>
                                        {item.publicationId.slice(0, 12)}
                                    </code>
                                    <span>
                                        {t("colUpdatedAt")} {formatDateTime(item.updatedAt, locale)}
                                    </span>
                                </div>
                            </div>
                            <Button
                                as={Link}
                                size="small"
                                href={nav.href("snapshots", { channel: channel.id, state: "" })}
                            >
                                {t("publicationsHeading")}
                            </Button>
                        </div>
                    ))}
                </div>
            ) : (
                <EmptyState
                    title={loading ? common("loading") : t("emptyPointers")}
                    description={loading ? undefined : help}
                >
                    {!loading && needsSetup && owner && (
                        <Button
                            as={Link}
                            href={`${projectPath}${
                                action === "source"
                                    ? "/settings/repository"
                                    : `/channels/${channel.id}?tab=settings#delivery`
                            }`}
                        >
                            {t(action === "source" ? "configureSource" : "configureDelivery")}
                        </Button>
                    )}
                </EmptyState>
            )}
        </section>
    );
}

function ClientConfig({
    publicBase,
    channels,
    initialChannel,
    config,
    scope,
    close,
}: {
    publicBase: string;
    channels: ChannelDto[];
    initialChannel: ChannelDto;
    config: ProjectRepoConfigDto;
    scope: ProjectScope;
    close: () => void;
}) {
    const t = useTranslations("Repositories");
    const [channelId, setChannelId] = useState(initialChannel.id);
    const channel = channels.find((c) => c.id === channelId) ?? initialChannel;
    const { items, loading, now, error } = useChannelSnapshots(scope, channel.id);
    const live = items.some(
        (item) => item.format === config.format && !unavailable(item, config, now),
    );
    const format = config.format.toUpperCase();
    const isApt = config.format === "apt";
    const label = t(isApt ? "aptSourcesLabel" : "rpmRepoLabel");
    const source = repositorySource(publicBase, channel.slug, config.format, config.aptComponent);
    const keyCommand = `sudo install -d -m 755 /etc/apt/keyrings && curl -fsSL ${source.baseUrl}/key.gpg |\n  sudo tee ${source.keyring} >/dev/null`;
    const value = isApt
        ? [
              "Types: deb",
              `URIs: ${source.baseUrl}`,
              `Suites: ${channel.slug}`,
              `Components: ${config.aptComponent}`,
              `Signed-By: ${source.keyring}`,
          ].join("\n")
        : [
              `[${source.repoId}]`,
              `name=${channel.name.replace(/[\r\n]+/g, " ")}`,
              `baseurl=${source.baseUrl}/${channel.slug}/$basearch/`,
              "enabled=1",
              `gpgcheck=${config.rpmRequirePackageSig ? 1 : 0}`,
              "repo_gpgcheck=1",
              `gpgkey=${publicBase}/rpm/key.asc`,
          ].join("\n");
    return (
        <Dialog
            width="xlarge"
            title={t("template", { format })}
            onClose={close}
        >
            <div className={styles.stack}>
                <ChannelSelect
                    channels={channels}
                    selected={channel.id}
                    onSelect={setChannelId}
                />
                <div className={styles.pair}>
                    <span className={styles.muted}>{t("publicBaseLabel")}</span>
                    <code>{publicBase}</code>
                </div>
                {error ? (
                    <Banner
                        variant="critical"
                        title={error}
                    />
                ) : (
                    !loading
                    && !live && (
                        <Banner
                            variant="info"
                            title={t("templateHint", { format })}
                        />
                    )
                )}
                {isApt && (
                    <div className="gh-dialog-section">
                        <div className={styles.row}>
                            <strong>{t("aptKeyCommand")}</strong>
                            <CopyButton value={keyCommand} />
                        </div>
                        <pre className={styles.snippet}>{keyCommand}</pre>
                    </div>
                )}
                <div className="gh-dialog-section">
                    <div className={styles.row}>
                        <strong>{label}</strong>
                        <CopyButton
                            value={value}
                            label={t("copyConfig")}
                        />
                    </div>
                    <pre className={styles.snippet}>{value}</pre>
                    <span className={styles.muted}>
                        {t("oneChannel", { channel: channel.slug })}
                    </span>
                </div>
            </div>
        </Dialog>
    );
}
