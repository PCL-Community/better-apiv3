import { GearIcon, GitBranchIcon, PlusIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    Label,
    Link,
    LinkButton,
    Text,
    TextInput,
} from "@primer/react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { EmptyState } from "@/components/empty-state";
import { useFlash } from "@/components/flash";
import { FormDialog } from "@/components/form-dialog";
import { ListToolbar } from "@/components/list-toolbar";
import ConsoleLink from "@/components/router-link";
import { useUpdateProject, type ChannelDto } from "@/features/projects/queries";
import type { PublicationAccess } from "@/features/releases/access";
import { PublicationTools } from "@/features/releases/channel-publication";
import type { currentUpdates } from "@/features/releases/settings";
import { usePolicyPolling, usePublication } from "@/features/releases/use-publication";
import { localizeApiError } from "@/i18n/errors";
import { formatDateTime } from "@/lib/format";

export function ChannelManager({
    organizationId,
    projectId,
    channels,
    updates,
    access,
    canManage,
}: {
    organizationId: string;
    projectId: string;
    channels: ChannelDto[];
    updates: Awaited<ReturnType<typeof currentUpdates>>;
    access: PublicationAccess;
    canManage: boolean;
}) {
    const publication = usePublication(access);
    const automation = useTranslations("Automation");
    const t = useTranslations("Channels");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();

    const updateProject = useUpdateProject();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [slug, setSlug] = useState("");
    const [name, setName] = useState("");
    const project = `/admin/organizations/${organizationId}/projects/${projectId}`;
    const configs = new Map(access?.channels.map((item) => [item.id, item]));
    const live = new Map(updates.map((item) => [item.channelId, item]));
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    usePolicyPolling(
        { orgId: organizationId, projectId },
        {
            active: !!access?.channels.some((channel) => channel.busy),
            scheduled: !!access?.channels.some((channel) => channel.enabled && channel.scheduled),
            paused: createOpen || pending || !!publication.dialog,
        },
    );

    async function createChannel() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await updateProject({
                kind: "add_channel",
                name: name.trim(),
                slug: slug.trim(),
            });

            showFlash(t("createdFlash"), "success");
            setCreateOpen(false);
            setSlug("");
            setName("");
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("createFailed")));
        } finally {
            setPending(false);
        }
    }

    return (
        <>
            <div style={{ display: "grid", gap: 16 }}>
                {publication.dialog}
                <ListToolbar
                    filters={
                        access && (access.channels.length > 0 || !access.owner) ? (
                            <PublicationTools
                                access={access}
                                tools={publication}
                            />
                        ) : null
                    }
                    action={
                        canManage ? (
                            <Button
                                variant="primary"
                                leadingVisual={PlusIcon}
                                onClick={() => {
                                    setError(null);
                                    setCreateOpen(true);
                                }}
                            >
                                {t("newChannel")}
                            </Button>
                        ) : null
                    }
                />
                {channels.length ? (
                    <section
                        className="gh-box"
                        aria-label={t("listAriaLabel")}
                    >
                        {channels.map((channel) => {
                            const config = configs.get(channel.id);
                            const update = live.get(channel.id);
                            const href = `${project}/channels/${channel.id}`;
                            const releaseId = update?.releaseId;
                            const time = update?.publishedAt;
                            return (
                                <div
                                    key={channel.id}
                                    className="gh-box-row gh-list-row"
                                >
                                    <div className="gh-row-content">
                                        <div className="gh-row-actions">
                                            <GitBranchIcon fill="var(--fgColor-muted)" />
                                            <Link
                                                as={ConsoleLink}
                                                href={href}
                                                style={{
                                                    fontWeight: 600,
                                                    fontSize: 16,
                                                }}
                                            >
                                                {channel.name}
                                            </Link>
                                            <code className="gh-code">{channel.slug}</code>
                                            {config && (
                                                <Label
                                                    variant={
                                                        config.enabled ? "accent" : "secondary"
                                                    }
                                                >
                                                    {automation(
                                                        config.enabled
                                                            ? config.scheduled
                                                                ? "scheduled"
                                                                : "manual"
                                                            : "disabled",
                                                    )}
                                                </Label>
                                            )}
                                            {update?.paused && (
                                                <Label variant="attention">
                                                    {t("currentPaused")}
                                                </Label>
                                            )}
                                            {config?.busy && (
                                                <Label variant="attention">{t("inProgress")}</Label>
                                            )}
                                        </div>
                                        <div className="gh-row-actions gh-muted">
                                            {releaseId ? (
                                                <Link
                                                    as={ConsoleLink}
                                                    href={`${project}/releases/${releaseId}`}
                                                >
                                                    {update?.version}
                                                </Link>
                                            ) : (
                                                t("noRelease")
                                            )}
                                            {time
                                                && t("updated", {
                                                    date: formatDateTime(time, locale),
                                                })}
                                            {config?.enabled
                                                && config.scheduled
                                                && config.nextCheck && (
                                                    <span>
                                                        {automation("next", {
                                                            time: formatDateTime(
                                                                config.nextCheck,
                                                                locale,
                                                            ),
                                                        })}
                                                    </span>
                                                )}
                                        </div>
                                        {config?.lastError && (
                                            <span style={{ color: "var(--fgColor-danger)" }}>
                                                {config.lastError === "HEAD_EXPIRED"
                                                    ? automation("headExpired")
                                                    : config.lastError === "BASELINE_ROTATING"
                                                      ? tApiErrors("BASELINE_ROTATING")
                                                      : config.lastError}
                                            </span>
                                        )}
                                    </div>
                                    {canManage && (
                                        <LinkButton
                                            as={ConsoleLink}
                                            href={`${href}?tab=settings`}
                                            leadingVisual={GearIcon}
                                        >
                                            {t("settings")}
                                        </LinkButton>
                                    )}
                                </div>
                            );
                        })}
                    </section>
                ) : (
                    <EmptyState
                        title={t("emptyTitle")}
                        description={t("emptyDesc")}
                    />
                )}
            </div>

            {createOpen ? (
                <FormDialog
                    title={t("newChannel")}
                    subtitle={t("createSubtitle")}
                    confirmLabel={t("createConfirm")}
                    pending={pending}
                    confirmDisabled={!slug.trim() || !name.trim()}
                    onCancel={() => {
                        if (!pending) {
                            setCreateOpen(false);
                            setSlug("");
                            setName("");
                            setError(null);
                        }
                    }}
                    onConfirm={() => {
                        void createChannel();
                    }}
                >
                    <div className="gh-dialog-stack">
                        {error ? (
                            <Banner
                                variant="critical"
                                title={error}
                            />
                        ) : null}
                        <div className="dialog-grid-2">
                            <FormControl
                                disabled={pending}
                                required
                            >
                                <FormControl.Label>{t("slugLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    value={slug}
                                    placeholder="beta"
                                    onChange={(event) => setSlug(event.target.value.toLowerCase())}
                                />
                                <FormControl.Caption>{t("slugCaption")}</FormControl.Caption>
                            </FormControl>
                            <FormControl
                                disabled={pending}
                                required
                            >
                                <FormControl.Label>{t("displayNameLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    value={name}
                                    placeholder={t("displayNamePlaceholder")}
                                    onChange={(event) => setName(event.target.value)}
                                />
                                <FormControl.Caption>{t("displayNameCaption")}</FormControl.Caption>
                            </FormControl>
                        </div>
                        <div className="gh-dialog-preset-row">
                            <Text
                                size="small"
                                style={{ color: "var(--fgColor-muted)" }}
                            >
                                {t("presetsLabel")}
                            </Text>
                            {[
                                { slug: "stable", name: t("presetStable") },
                                { slug: "beta", name: t("presetBeta") },
                                { slug: "nightly", name: t("presetNightly") },
                                { slug: "canary", name: t("presetCanary") },
                            ].map((preset) => (
                                <button
                                    key={preset.slug}
                                    type="button"
                                    className="gh-dialog-preset-chip"
                                    data-active={slug === preset.slug ? "true" : undefined}
                                    disabled={pending}
                                    onClick={() => {
                                        setSlug(preset.slug);
                                        setName(preset.name);
                                    }}
                                >
                                    {preset.name} ({preset.slug})
                                </button>
                            ))}
                        </div>
                        {slug.trim() ? (
                            <div className="gh-dialog-summary">
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">
                                        {t("publicManifestPath")}
                                    </span>
                                    <span className="gh-dialog-kv-value">
                                        <code className="gh-code">updates/{slug.trim()}</code>
                                    </span>
                                </div>
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">
                                        {t("defaultSignatureReq")}
                                    </span>
                                    <span className="gh-dialog-kv-value">ML-DSA-87 + RSA-4096</span>
                                </div>
                            </div>
                        ) : null}
                    </div>
                </FormDialog>
            ) : null}
        </>
    );
}
