import { Banner, Button, Link } from "@primer/react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useTranslations } from "use-intl";

import { ApiClientError } from "@/api/errors";
import { invalidateProject, refreshAfterWrite } from "@/app/query-client";
import { actionSignal } from "@/app/session-events";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useFlash } from "@/components/flash";
import { SettingsNavigation } from "@/components/settings-navigation";
import { useProjectScope, type TargetDto } from "@/features/projects/queries";
import { signingKey, validateApprovers } from "@/features/releases/device";
import type { AutomationSettings } from "@/features/releases/model";
import type { Channel } from "@/features/releases/release-dialogs";
import { saveChannel, type BuildProfile } from "@/features/releases/settings";
import { localizeApiError } from "@/i18n/errors";
import { fingerprint } from "@/lib/key-fingerprint";

import {
    AccessSettings,
    algorithms,
    buildIncomplete,
    BuildSettings,
    initialFields,
    signingIncomplete,
    SigningSettings,
    type Distribution,
    type FieldError,
} from "./settings-fields";
import styles from "./settings.module.css";

const split = (value: string) => value.trim().split(/\s+/).filter(Boolean);
const sameItems = (a: string[], b: string[]) =>
    a.length === b.length && a.every((item) => b.includes(item));

function namedInput(form: HTMLFormElement | null, name: string) {
    const field = form?.elements.namedItem(name);
    const input = field instanceof RadioNodeList ? field[0] : field;
    return input instanceof HTMLElement ? input : null;
}

function fieldForPath(path: string) {
    const [name, index] = path.split(".");
    switch (name) {
        case "targetIds":
            return "target";
        case "keys":
            return algorithms[Number(index)] ?? algorithms[0];
        case "signerTokenHashes":
            return `${algorithms[Number(index)] ?? algorithms[0]}-hash`;
        case "approvalKeys":
            return "approvers";
        case "github":
            return "followUps";
        case "schedule":
            return index ?? "basePointer";
        default:
            return name ?? "";
    }
}

export function ChannelSettings({
    channelName,
    profile,
    channelSlug,
    projectPath,
    available,
    settings,
    targets,
    device,
    channel,
    onSaved,
    onClose,
    onCreateDevice,
    busy,
    disableBlocked,
}: {
    channelName: string;
    channelSlug: string;
    projectPath: string;
    available: Distribution;
    profile: BuildProfile;
    settings: AutomationSettings | null;
    targets: TargetDto[];
    device: string;
    channel: Channel;
    busy: boolean;
    disableBlocked: boolean;
    onSaved: () => void;
    onClose: () => void;
    onCreateDevice: () => Promise<string>;
}) {
    const t = useTranslations("Automation");
    const errors = useTranslations("ApiErrors");
    const channelText = useTranslations("Channels");
    const { showFlash } = useFlash();
    const [initial] = useState(() => initialFields(settings));
    const [values, setValues] = useState(initial);
    const [submitted, setSubmitted] = useState(false);
    const [saving, setSaving] = useState(false);
    const [creating, setCreating] = useState(false);
    const [confirmDisable, setConfirmDisable] = useState(false);
    const [disabling, setDisabling] = useState(false);
    const [error, setError] = useState<FieldError | null>(null);
    const channelKind = profile.channels[channelSlug];
    const defaults = {
        scheduled: channelKind ? channelKind === "nightly" : !!settings?.schedule,
        github: profile.github && (settings ? !!settings.github : channelKind !== "nightly"),
        rule:
            channelKind === "beta"
                ? ("beta" as const)
                : channelKind === "stable"
                  ? ("semver" as const)
                  : (settings?.versionRule ?? "semver"),
        prerelease: settings?.github?.prerelease ?? channelKind === "beta",
        targets: settings
            ? settings.targetIds.filter((id) => profile.targetIds.includes(id))
            : profile.targetIds,
        enabled: settings?.enabled ?? true,
        delivery: {
            apt: profile.repositories.includes("apt") && !!settings?.repositories?.includes("apt"),
            rpm: profile.repositories.includes("rpm") && !!settings?.repositories?.includes("rpm"),
            sparkle: profile.sparkle && !!settings?.sparkle,
            mirrors: !!settings?.mirrors,
        },
    };
    const [scheduled, setScheduled] = useState(defaults.scheduled);
    const [github, setGithub] = useState(defaults.github);
    const [rule, setRule] = useState(defaults.rule);
    const [prerelease, setPrerelease] = useState(defaults.prerelease);
    const [selected, setSelected] = useState(defaults.targets);
    const [delivery, setDelivery] = useState(defaults.delivery);
    const [enabled, setEnabled] = useState(defaults.enabled);
    const [view] = useState(channel);
    const [owner, setOwner] = useState(channel.actor);
    const [owners, setOwners] = useState(channel.deviceOwners);
    const [fingerprints, setFingerprints] = useState(channel.deviceFingerprints);
    const [devices, setDevices] = useState(() => [...new Set(settings?.approvalKeys)]);
    const [createdKey, setCreatedKey] = useState("");
    const currentDevice = createdKey || device;
    const pending = saving || creating || disabling || submitted;
    const locked = pending || busy;
    const dirty =
        !submitted
        && (enabled !== defaults.enabled
            || scheduled !== defaults.scheduled
            || github !== defaults.github
            || rule !== defaults.rule
            || JSON.stringify(delivery) !== JSON.stringify(defaults.delivery)
            || prerelease !== defaults.prerelease
            || !sameItems(selected, defaults.targets)
            || !sameItems(devices, settings?.approvalKeys ?? [])
            || Object.entries(values).some(([key, value]) => value !== (initial[key] ?? "")));
    const navigate = useNavigate();
    const scope = useProjectScope();
    const { mutateAsync: updateChannel } = useMutation({
        mutationFn: (request: Parameters<typeof saveChannel>) => saveChannel(...request),
        onSettled: refreshAfterWrite(() =>
            invalidateProject(
                scope,
                "targets",
                "summary",
                "overview",
                "plans",
                "distribution",
                "release-settings",
            ),
        ),
    });
    const form = useRef<HTMLFormElement | null>(null);
    const actions = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const editor = form.current;
        const footer = actions.current;
        if (!editor || !footer) {
            return;
        }

        function revealField() {
            const field = document.activeElement;
            if (
                field instanceof HTMLElement
                && editor?.contains(field)
                && !footer?.contains(field)
            ) {
                field.scrollIntoView({ block: "nearest" });
            }
        }

        const observer = new ResizeObserver(() => {
            editor.style.setProperty("--actions-height", `${footer.offsetHeight}px`);
            revealField();
        });
        observer.observe(footer);
        editor.addEventListener("focusin", revealField);
        return () => {
            observer.disconnect();
            editor.removeEventListener("focusin", revealField);
        };
    }, []);

    useEffect(() => {
        if (!error || pending) {
            return;
        }
        const focus =
            namedInput(form.current, error.field)
            ?? form.current?.querySelector<HTMLElement>('[role="alert"]');
        const section = focus?.closest<HTMLElement>("section[id]");
        if (section && location.hash !== `#${section.id}`) {
            void navigate({
                hash: section.id,
                search: true,
                replace: true,
                resetScroll: false,
                hashScrollIntoView: false,
            });
        }
        focus?.focus({ preventScroll: true });
        focus?.scrollIntoView({ block: "center" });
    }, [error, pending, navigate]);

    function report(field: string, message: string) {
        setError({
            field: namedInput(form.current, field) || field === "target" ? field : "",
            message,
        });
    }

    function input(name: string) {
        return {
            name,
            value: values[name] ?? "",
            onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
                const value = event.target.value;
                setValues((current) => ({ ...current, [name]: value }));
            },
        };
    }

    async function addDevices(local: boolean) {
        if (locked) {
            return;
        }
        setCreating(true);
        setError(null);
        try {
            const candidates = local
                ? [currentDevice || (await onCreateDevice())]
                : split(values.approvers ?? "");
            const next = [...new Set([...devices, ...candidates])];
            if (next.length > 64) {
                return report("approvers", t("editorDeviceLimit"));
            }
            await validateApprovers(candidates);

            const digests = await Promise.all(
                candidates.map(async (key) => [key, await fingerprint(key)]),
            );
            setFingerprints((current) => ({ ...current, ...Object.fromEntries(digests) }));
            setOwners((current) => ({
                ...Object.fromEntries(
                    candidates.map((key) => [key, local ? channel.actor : owner]),
                ),
                ...current,
            }));

            if (local) {
                setCreatedKey(candidates[0] ?? "");
            } else {
                setValues((current) => ({ ...current, approvers: "" }));
            }
            setDevices(next);
        } catch {
            report("approvers", t(local ? "deviceError" : "invalidApprovers"));
        } finally {
            setCreating(false);
        }
    }

    async function disable() {
        if (pending || !settings?.enabled || disableBlocked) {
            setConfirmDisable(false);
            return;
        }
        setDisabling(true);
        setError(null);
        try {
            const signal = actionSignal();
            await updateChannel([view, { ...settings, enabled: false }, owners, signal]);

            signal.throwIfAborted();
            setSubmitted(true);
            showFlash(t("editorDisabled"), "success");
            onSaved();
        } catch (e) {
            report("", localizeApiError(e, errors, t("failedAction")));
        } finally {
            setConfirmDisable(false);
            setDisabling(false);
        }
    }

    async function save() {
        if (locked || !form.current) {
            return;
        }
        const values = new FormData(form.current);
        const read = (key: string) => String(values.get(key) ?? "").trim();
        const targetIds = values.getAll("target").map(String);
        for (const input of form.current.elements) {
            if (
                !(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)
                || !input.willValidate
                || !input.name
            ) {
                continue;
            }
            if (input.name === "target" && !targetIds.length) {
                return report("target", t("missingTarget"));
            }
            if (input.name === "approvers" && !scheduled && !devices.length && !read(input.name)) {
                return report("approvers", t("missingOwnerKey"));
            }
            const required = input.required || input.ariaRequired === "true";
            if (!input.validity.valid || (required && !read(input.name))) {
                return report(
                    input.name,
                    input.validity.valueMissing || !input.validationMessage
                        ? t("requiredField")
                        : input.validationMessage,
                );
            }
        }
        if (!targetIds.length) {
            return report("target", t("missingTarget"));
        }
        const selectedTargets = targets.filter((target) => targetIds.includes(target.id));
        if (
            (delivery.apt || delivery.rpm)
            && !selectedTargets.some((target) => target.platform === "linux")
        ) {
            return report("target", t("linuxRequired"));
        }
        if (
            (delivery.apt || delivery.rpm)
            && selectedTargets.some(
                (target) => target.platform === "linux" && target.arch === "universal",
            )
        ) {
            return report("target", t("linuxArchitecture"));
        }
        if (delivery.sparkle && !selectedTargets.some((target) => target.platform === "macos")) {
            return report("target", t("macRequired"));
        }
        if (
            view.delegation
            && settings?.sparkle !== delivery.sparkle
            && view.delegation.sparkle !== delivery.sparkle
            && Number(read("policyVersion")) <= view.delegation.policyVersion
        ) {
            return report("policyVersion", errors("SPARKLE_POLICY_VERSION_REQUIRED"));
        }
        if (
            Object.keys(delivery).some(
                (key) =>
                    delivery[key as keyof Distribution] && !available[key as keyof Distribution],
            )
        ) {
            return report("", t("distributionUnavailable"));
        }
        const signerTokenHashes = algorithms.map((algorithm) => read(`${algorithm}-hash`));
        const invalidHash = signerTokenHashes.findIndex(
            (hash, i) => !/^[a-f0-9]{64}$/.test(hash) || signerTokenHashes.indexOf(hash) !== i,
        );
        if (invalidHash >= 0) {
            return report(`${algorithms[invalidHash]}-hash`, t("invalidHashes"));
        }
        const lifetimeHours = Number(read("lifetimeHours"));
        const renewHours = Number(read("renewHours"));
        if (lifetimeHours <= renewHours) {
            return report("renewHours", t("invalidLifetime"));
        }
        const approvalKeys = [...new Set([...devices, ...split(read("approvers"))])];
        if (approvalKeys.length > 64) {
            return report("approvers", t("editorDeviceLimit"));
        }
        let followUps: NonNullable<AutomationSettings["github"]>["followUps"] = [];
        if (!scheduled && github && profile.followUps?.length) {
            const raw = read("followUps");
            if (/private[-_ ]?key|-----BEGIN|secret|token/i.test(raw)) {
                return report("followUps", t("invalidFollowUps"));
            }
            try {
                followUps = JSON.parse(raw);
                if (!Array.isArray(followUps)) {
                    return report("followUps", t("invalidFollowUps"));
                }
            } catch {
                return report("followUps", t("invalidFollowUps"));
            }
        }
        setSaving(true);
        setError(null);
        try {
            const signal = actionSignal();
            const keys: AutomationSettings["keys"] = [];
            for (const algorithm of algorithms) {
                try {
                    keys.push(await signingKey(algorithm, read(algorithm)));
                } catch {
                    return report(algorithm, t("invalidKeys"));
                }
            }
            try {
                await validateApprovers(approvalKeys);
            } catch {
                return report("approvers", t("invalidApprovers"));
            }
            if (
                settings
                && Number(read("epoch")) <= settings.epoch
                && keys.some((key) => !settings.keys.some((saved) => saved.keyid === key.keyid))
            ) {
                return report("epoch", t("editorRotate"));
            }
            const config: AutomationSettings = {
                repository: profile.repository,
                repositoryId: profile.repositoryId,
                ref: profile.ref,
                workflow: profile.workflow,
                reusableWorkflows: profile.reusableWorkflows,
                versionRule: rule,
                baseline: profile.baseline,
                repositories: profile.repositories.filter((format) => delivery[format]),
                mirrors: delivery.mirrors,
                sparkle: delivery.sparkle,
                ...(scheduled ? { retention: Number(read("retention")) } : {}),
                epoch: Number(read("epoch")),
                policyVersion: Number(read("policyVersion")),
                lifetimeHours,
                renewHours,
                enabled,
                targetIds,
                keys,
                signerTokenHashes,
                approvalKeys,
                schedule: scheduled
                    ? {
                          cron: read("cron"),
                          timezone: read("timezone"),
                          versionFile: profile.versionFile,
                          basePointer: profile.basePointer,
                          codePointer: profile.codePointer,
                          suffix: "nightly",
                      }
                    : null,
                github:
                    !scheduled && github
                        ? { prerelease: values.has("prerelease"), followUps }
                        : null,
            };

            await updateChannel([
                view,
                config,
                {
                    ...Object.fromEntries(split(read("approvers")).map((key) => [key, owner])),
                    ...owners,
                },
                signal,
            ]);

            signal.throwIfAborted();
            setSubmitted(true);
            showFlash(t("saved"), "success");
            onSaved();
        } catch (e) {
            const path = e instanceof ApiClientError ? e.problem?.errors?.[0]?.path : "";
            const message = localizeApiError(e, errors, t("failedAction"));
            if (e instanceof ApiClientError && e.code === "INVALID_CRON") {
                return report("cron", t("invalidSchedule"));
            }
            if (
                e instanceof ApiClientError
                && (e.code === "BUILD_POLICY_UPDATE"
                    || e.code === "SPARKLE_POLICY_VERSION_REQUIRED")
            ) {
                return report("policyVersion", message);
            }
            if (
                e instanceof ApiClientError
                && (e.code === "BUILD_FOLLOW_UP_INPUTS" || e.code === "BUILD_FOLLOW_UP_INVALID")
            ) {
                return report("followUps", message);
            }
            report(fieldForPath(path ?? ""), path ? `${message} (${path})` : message);
        } finally {
            setSaving(false);
        }
    }

    const fields = { settings, disabled: locked, error, input };
    const buildTargets = targets.filter((item) => profile.targetIds.includes(item.id));
    const sections = [
        {
            id: "build",
            label: t("editorBuild"),
            missing: buildIncomplete(
                input,
                scheduled,
                buildTargets.some((item) => selected.includes(item.id)),
            ),
        },
        {
            id: "delivery",
            label: t("distribution"),
            missing: false,
        },
        {
            id: "signing",
            label: t("settingsSigning"),
            missing: signingIncomplete(input),
        },
        ...(scheduled
            ? []
            : [
                  {
                      id: "access",
                      label: t("settingsAccess"),
                      missing: !devices.length && !values.approvers?.trim(),
                  },
              ]),
    ];
    const incomplete = sections.filter((item) => item.missing);
    const links = (items: typeof sections) =>
        items.map((item) => (
            <Link
                key={item.id}
                href={`#${item.id}`}
            >
                {item.label}
            </Link>
        ));
    return (
        <div className="gh-form-page">
            <nav
                aria-label={channelText("setupNav")}
                className="gh-settings-links"
            >
                {incomplete.length > 0 && (
                    <span className="gh-settings-required">
                        <strong>{channelText("requiredSetup")}</strong>
                        {links(incomplete)}
                    </span>
                )}
                {links(sections.filter((item) => !item.missing))}
            </nav>
            <form
                ref={form}
                noValidate
                autoComplete="off"
                aria-label={t("settings")}
                className={`gh-page-sections ${styles.editor}`}
                onChange={() => setError(null)}
                onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                }}
            >
                {error && !error.field && (
                    <div
                        role="alert"
                        tabIndex={-1}
                    >
                        <Banner
                            variant="critical"
                            title={error.message}
                        />
                    </div>
                )}
                <BuildSettings
                    {...fields}
                    profile={profile}
                    projectPath={projectPath}
                    available={available}
                    delivery={delivery}
                    onDelivery={setDelivery}
                    rule={rule}
                    onRule={setRule}
                    lockedRule={!!channelKind}
                    targets={buildTargets}
                    enabled={enabled}
                    onEnable={setEnabled}
                    scheduled={scheduled}
                    onSchedule={setScheduled}
                    github={github}
                    onGithub={setGithub}
                    selected={selected}
                    onTargets={setSelected}
                    prerelease={prerelease}
                    onPrerelease={setPrerelease}
                />
                <SigningSettings
                    {...fields}
                    staleSparkle={view.staleSparkle}
                />
                {!scheduled && (
                    <AccessSettings
                        members={view.members}
                        owner={owner}
                        owners={owners}
                        fingerprints={fingerprints}
                        onOwner={setOwner}
                        input={input}
                        disabled={locked}
                        scheduled={scheduled}
                        error={error}
                        device={currentDevice}
                        devices={devices}
                        creating={creating}
                        onRemove={(key) => {
                            setDevices((current) => current.filter((item) => item !== key));
                            setError(null);
                        }}
                        onCreate={() => void addDevices(true)}
                        onAdd={() => void addDevices(false)}
                    />
                )}
                <div
                    ref={actions}
                    className={styles.actions}
                >
                    {dirty && <span className="gh-muted">{t("editorUnsaved")}</span>}
                    <SettingsNavigation
                        dirty={dirty}
                        pending={pending}
                        onClose={onClose}
                    />
                    <Button
                        variant="primary"
                        type="submit"
                        loading={saving}
                        disabled={locked}
                    >
                        {t("save")}
                    </Button>
                </div>
            </form>
            {settings?.enabled && (
                <div className="gh-box gh-danger-box">
                    <div className="gh-danger-row">
                        <div className="gh-danger-copy">
                            <strong>{t("editorDisable")}</strong>
                            <span className="gh-muted">{t("editorDisableHint")}</span>
                        </div>
                        <Button
                            type="button"
                            variant="danger"
                            disabled={pending || disableBlocked}
                            onClick={() => setConfirmDisable(true)}
                        >
                            {t("editorDisable")}
                        </Button>
                    </div>
                </div>
            )}
            {confirmDisable && (
                <ConfirmDialog
                    title={t("editorDisableTitle", { channel: channelName })}
                    confirmLabel={t("editorDisable")}
                    pending={disabling}
                    onCancel={() => setConfirmDisable(false)}
                    onConfirm={() => void disable()}
                >
                    {t("editorDisableWarning")}
                </ConfirmDialog>
            )}
        </div>
    );
}
