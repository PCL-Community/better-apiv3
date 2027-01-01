import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { PageTabs } from "@/components/admin/page-tabs";
import { localizeApiError } from "@/i18n/errors";
import { useUpdateProject } from "@/client/projects";
import { formatDateTime } from "@/lib/format";

import type { BuildProfile, currentUpdates } from "@/client/releases";
import type { ChannelDto, TargetDto } from "@/client/types";

import { GitCommitIcon, RocketIcon } from "@primer/octicons-react";
import { Banner, Button, FormControl, Label, Link, LinkButton, TextInput } from "@primer/react";
import { useLocale, useTranslations } from "use-intl";
import { useRouter, useRefresh } from "@/client/navigation";
import { useEffect, useState } from "react";
import type { PublicationAccess } from "../../automation/access";
import { PublicationTools } from "../../automation/channel-publication";
import { ChannelSettings } from "../../automation/channel-settings";
import { getDeviceKey } from "../../automation/device";
import { PlanStatus } from "../../automation/plan-actions";
import { type Channel, ChannelSummary } from "../../automation/release-dialogs";
import type { Distribution } from "../../automation/settings-fields";
import { type Plan, usePublication, usePublicationRefresh } from "../../automation/use-publication";

type SettingsProps = {
    channel: ChannelDto;
    profile: BuildProfile | null;
    available: Distribution;
    projectPath: string;
    dashboard: Channel | null;
    targets: TargetDto[];
    canDelete: boolean;
    deletionRequiresOwner: boolean;
    access: PublicationAccess;
};

export function ChannelView({
    tab,
    plans,
    update,
    editable,
    ...props
}: SettingsProps & {
    tab: "overview" | "history" | "settings";
    plans: Plan[];
    update: Awaited<ReturnType<typeof currentUpdates>>[number] | null;
    editable: boolean;
}) {
    const { projectPath, channel, access } = props;
    const tApiErrors = useTranslations("ApiErrors");
    const t = useTranslations("Channels");
    const a = useTranslations("Automation");
    const locale = useLocale();
    const tools = usePublication(access);
    const path = `${projectPath}/channels/${channel.id}`;
    const config = access?.channels.find((item) => item.id === channel.id);
    const history = tab === "history";
    const settings = tab === "settings";
    const automate = !!config?.enabled;
    const busy =
        config?.busy
        ?? plans.some((plan) => !["published", "failed", "cancelled"].includes(plan.state));
    usePublicationRefresh({
        active: busy,
        scheduled: !settings && automate && config.scheduled,
        paused: !!tools.dialog,
        target: "both",
    });

    return (
        <div className="gh-page-sections">
            <PageTabs
                label={t("detailsNav")}
                items={[
                    {
                        id: "overview",
                        label: t("overview"),
                        href: path,
                        active: tab === "overview",
                    },
                    {
                        id: "history",
                        label: t("history"),
                        href: `${path}?tab=history`,
                        active: history,
                    },
                    ...(editable
                        ? [
                              {
                                  id: "settings",
                                  label: t("settings"),
                                  href: `${path}?tab=settings`,
                                  active: settings,
                              },
                          ]
                        : []),
                ]}
            />
            {settings ? (
                <Settings {...props} />
            ) : (
                <>
                    {tools.dialog}
                    {!history && (
                        <section className="gh-section">
                            <div className="gh-section-header">
                                <h2 className="gh-section-title">{t("currentVersion")}</h2>
                                {access && config?.enabled && !config.scheduled && !busy && (
                                    <LinkButton
                                        variant="primary"
                                        leadingVisual={RocketIcon}
                                        href={`${projectPath}/releases/new?channel=${channel.id}`}
                                    >
                                        {a("publishAction")}
                                    </LinkButton>
                                )}
                            </div>
                            <div className="gh-row-actions">
                                {update && (
                                    <>
                                        <Link
                                            href={`${projectPath}/releases/${update.releaseId}`}
                                            style={{
                                                fontSize: 18,
                                                fontWeight: 600,
                                                overflowWrap: "anywhere",
                                            }}
                                        >
                                            {update.version}
                                        </Link>
                                        <Label variant={update.paused ? "attention" : "success"}>
                                            {t(update.paused ? "currentPaused" : "live")}
                                        </Label>
                                    </>
                                )}
                                {!update && <strong>{t("notPublished")}</strong>}
                                <code className="gh-code">{channel.slug}</code>
                                {busy && <Label variant="attention">{t("inProgress")}</Label>}
                                {config && (
                                    <Label variant={automate ? "accent" : "secondary"}>
                                        {a(
                                            automate
                                                ? config.scheduled
                                                    ? "scheduled"
                                                    : "manual"
                                                : "disabled",
                                        )}
                                    </Label>
                                )}
                                {update && (
                                    <span className="gh-muted">
                                        {t("updated", {
                                            date: formatDateTime(update.publishedAt, locale),
                                        })}
                                    </span>
                                )}
                            </div>
                            {!update && !config && editable && (
                                <Link href={`${path}?tab=settings`}>{t("configureLink")}</Link>
                            )}
                            {config && (
                                <div className="gh-row-actions gh-muted">
                                    <GitCommitIcon />
                                    <span>
                                        {config.repository} ({config.ref})
                                    </span>
                                    {config.scheduled && config.enabled && config.nextCheck && (
                                        <span>
                                            {a("next", {
                                                time: formatDateTime(config.nextCheck, locale),
                                            })}
                                        </span>
                                    )}
                                </div>
                            )}
                            {config?.lastError && (
                                <Banner
                                    variant="critical"
                                    title={
                                        config.lastError === "HEAD_EXPIRED"
                                            ? a("headExpired")
                                            : config.lastError === "BASELINE_ROTATING"
                                              ? tApiErrors("BASELINE_ROTATING")
                                              : config.lastError
                                    }
                                />
                            )}
                            {access && config && (
                                <div className="gh-row-actions">
                                    <PublicationTools
                                        access={access}
                                        tools={tools}
                                    />
                                </div>
                            )}
                        </section>
                    )}
                    {!!plans.length && (
                        <section className="gh-section">
                            <div className="gh-section-header">
                                <h2 className="gh-section-title">
                                    {history ? t("history") : t("latest")}
                                </h2>
                                {!history && (
                                    <Link href={`${path}?tab=history`}>{t("viewHistory")}</Link>
                                )}
                            </div>
                            <div className="gh-box">
                                {plans.map((plan) => (
                                    <div
                                        key={plan.id}
                                        className="gh-box-row gh-list-row"
                                    >
                                        <div className="gh-row-content">
                                            <Link
                                                href={`${projectPath}/releases/${plan.id}`}
                                                style={{ fontWeight: 600 }}
                                            >
                                                {plan.version}
                                            </Link>
                                            <span className="gh-meta-strip">
                                                {plan.commit && (
                                                    <code>{plan.commit.slice(0, 12)}</code>
                                                )}
                                                <span>
                                                    {formatDateTime(plan.createdAt, locale)} UTC
                                                </span>
                                            </span>
                                        </div>
                                        <PlanStatus plan={plan} />
                                    </div>
                                ))}
                            </div>
                        </section>
                    )}
                    {history && !plans.length && <p className="gh-muted">{t("noRecords")}</p>}
                </>
            )}
        </div>
    );
}

function Settings({
    channel,
    profile,
    available,
    projectPath,
    access,
    targets,
    dashboard,
    canDelete,
    deletionRequiresOwner,
}: SettingsProps) {
    const t = useTranslations("Channels");
    const a = useTranslations("Automation");
    const errors = useTranslations("ApiErrors");
    const { showFlash } = useFlash();
    const router = useRouter();
    const refresh = useRefresh();
    const updateProject = useUpdateProject(channel.projectId);
    const [name, setName] = useState(channel.name);
    const [renaming, setRenaming] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const [device, setDevice] = useState("");
    const path = `${projectPath}/channels/${channel.id}`;
    const deviceId = access?.deviceId;
    const supported =
        profile
        && (!Object.keys(profile.channels).length || Object.hasOwn(profile.channels, channel.slug));
    const editable = access?.owner && dashboard;

    useEffect(() => {
        if (!deviceId) {
            return;
        }
        let ignore = false;
        void getDeviceKey(deviceId)
            .then((key) => {
                if (!ignore) {
                    setDevice(key);
                }
            })
            .catch(() => {});
        return () => {
            ignore = true;
        };
    }, [deviceId]);

    async function submit(remove: boolean) {
        if (pending) {
            return;
        }
        setPending(true);
        setError("");
        try {
            await updateProject(
                remove
                    ? { kind: "delete_channel", id: channel.id }
                    : { kind: "rename_channel", id: channel.id, name: name.trim() },
            );

            showFlash(t(remove ? "deletedFlash" : "updatedFlash"), "success");
            if (remove) {
                await router.replace(`${projectPath}/channels`);
            } else {
                setRenaming(false);
                await refresh("release-settings");
            }
        } catch (e) {
            setError(localizeApiError(e, errors, t(remove ? "deleteFailed" : "updateFailed")));
        } finally {
            setPending(false);
        }
    }

    return (
        <div className="gh-form-page">
            <section
                className="gh-section"
                id="general"
            >
                <div className="gh-section-header">
                    <h2 className="gh-section-title">{t("editGeneral")}</h2>
                </div>
                <div
                    className="gh-row-actions"
                    style={{ justifyContent: "space-between" }}
                >
                    <div className="gh-row-content">
                        <strong>{channel.name}</strong>
                        <span className="gh-muted">
                            {t("slugImmutableLabel")}{" "}
                            <code className="gh-code">{channel.slug}</code>
                        </span>
                    </div>
                    <Button
                        onClick={() => {
                            setName(channel.name);
                            setError("");
                            setRenaming(true);
                        }}
                    >
                        {t("rename")}
                    </Button>
                </div>
                {renaming && (
                    <FormDialog
                        title={t("editTitle")}
                        subtitle={t("editSubtitle")}
                        confirmLabel={t("saveChanges")}
                        pending={pending}
                        confirmDisabled={!name.trim() || name.trim() === channel.name}
                        onCancel={() => !pending && setRenaming(false)}
                        onConfirm={() => void submit(false)}
                    >
                        <FormControl
                            disabled={pending}
                            required
                        >
                            <FormControl.Label>{t("displayNameLabel")}</FormControl.Label>
                            <TextInput
                                block
                                value={name}
                                onChange={(event) => setName(event.target.value)}
                                maxLength={100}
                            />
                            {error && (
                                <FormControl.Validation variant="error">
                                    {error}
                                </FormControl.Validation>
                            )}
                        </FormControl>
                    </FormDialog>
                )}
            </section>
            {dashboard?.busy && (
                <Banner
                    variant="warning"
                    title={t("busyHint")}
                />
            )}
            {editable && !supported ? (
                <section
                    className="gh-section"
                    id="build"
                >
                    <header className="gh-section-header">
                        <h2 className="gh-section-title">{t("buildRelease")}</h2>
                    </header>
                    <p className="gh-muted">{t(profile ? "unsupported" : "needsProfile")}</p>
                    <div>
                        <LinkButton href={`${projectPath}/settings/repository`}>
                            {t("sourceSettings")}
                        </LinkButton>
                    </div>
                </section>
            ) : editable && profile ? (
                <ChannelSettings
                    available={available}
                    profile={profile}
                    channelSlug={channel.slug}
                    projectPath={projectPath}
                    busy={dashboard.busy}
                    disableBlocked={dashboard.disableBlocked}
                    channelName={channel.name}
                    settings={dashboard.settings}
                    targets={targets}
                    device={device}
                    channel={dashboard}
                    onCreateDevice={async () => {
                        const key = await getDeviceKey(access.deviceId, true);
                        setDevice(key);
                        return key;
                    }}
                    onClose={() => router.push(path, { ignoreBlocker: true })}
                    onSaved={() => {
                        void router
                            .replace(path, { ignoreBlocker: true })
                            .then(() => refresh("release-settings"));
                    }}
                />
            ) : (
                <section
                    className="gh-section"
                    id="build"
                >
                    <div className="gh-section-header">
                        <h2 className="gh-section-title">{a("title")}</h2>
                    </div>
                    {dashboard?.settings ? (
                        <ChannelSummary
                            channel={dashboard}
                            targets={targets}
                        />
                    ) : (
                        <span className="gh-muted">{t("manageHint")}</span>
                    )}
                </section>
            )}
            <section className="gh-section">
                <h2 className="gh-section-title">{t("danger")}</h2>
                <div
                    className="gh-box gh-box-row gh-list-row"
                    style={{ borderColor: "var(--borderColor-danger-muted)" }}
                >
                    <div className="gh-row-content">
                        <strong>{t("deleteTitle")}</strong>
                        <span className="gh-muted">
                            {t(deletionRequiresOwner ? "ownerDeleteHint" : "deleteHint")}
                        </span>
                    </div>
                    <Button
                        variant="danger"
                        disabled={pending || !canDelete}
                        onClick={() => {
                            setError("");
                            setDeleting(true);
                        }}
                    >
                        {t("deleteTitle")}
                    </Button>
                </div>
            </section>
            {deleting && (
                <ConfirmDialog
                    title={t("deleteTitle")}
                    confirmLabel={t("deleteTitle")}
                    pending={pending}
                    onCancel={() => {
                        setDeleting(false);
                        setError("");
                    }}
                    onConfirm={() => void submit(true)}
                >
                    {error && (
                        <Banner
                            variant="critical"
                            title={error}
                        />
                    )}
                    <strong>
                        {channel.name} ({channel.slug})
                    </strong>
                    {t("deleteConfirmDesc")}
                </ConfirmDialog>
            )}
        </div>
    );
}
