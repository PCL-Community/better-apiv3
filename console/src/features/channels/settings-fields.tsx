import {
    Banner,
    Button,
    Checkbox,
    FormControl,
    Label,
    Link,
    Select,
    Textarea,
    TextInput,
} from "@primer/react";
import { useState, type ChangeEvent } from "react";
import { useTranslations } from "use-intl";

import { DialogOptionRow } from "@/components/dialog-option-row";
import ConsoleLink from "@/components/router-link";
import type { TargetDto } from "@/features/projects/queries";
import type { AutomationSettings } from "@/features/releases/model";
import type { BuildProfile } from "@/features/releases/settings";

import styles from "./settings.module.css";

export const algorithms = ["ml-dsa-87", "rsa-4096-pss-sha512"] as const;
const algorithmNames = {
    "ml-dsa-87": "ML-DSA-87",
    "rsa-4096-pss-sha512": "RSA-4096-PSS-SHA512",
};
const schedule = [
    ["cron", "0 0 * * *"],
    ["timezone", "UTC"],
    ["retention", "30"],
] as const;
const numbers = [
    ["epoch", 1],
    ["policyVersion", 1],
    ["lifetimeHours", 48],
    ["renewHours", 12],
] as const;
export type FieldError = { field: string; message: string };
type Fields = {
    settings: AutomationSettings | null;
    disabled: boolean;
    error: FieldError | null;
    input: (name: string) => {
        name: string;
        value: string;
        onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
    };
};

export function initialFields(settings: AutomationSettings | null) {
    const values: Record<string, string> = {
        followUps: JSON.stringify(settings?.github?.followUps ?? [], null, 2),
        approvers: "",
    };
    for (const [name, fallback] of schedule) {
        values[name] =
            name === "retention"
                ? String(settings?.retention ?? fallback)
                : (settings?.schedule?.[name] ?? fallback);
    }
    for (const [name, fallback] of numbers) {
        values[name] = String(settings?.[name] ?? fallback);
    }
    settings?.keys.forEach((key, index) => {
        values[key.algorithm] = key.spkiBase64;
        values[`${key.algorithm}-hash`] = settings.signerTokenHashes[index] ?? "";
    });
    return values;
}

function Heading({ title, missing }: { title: string; missing: boolean }) {
    const t = useTranslations("Automation");
    return (
        <div className="gh-section-header">
            <h2 className="gh-section-title">{title}</h2>
            {missing && <Label variant="attention">{t("editorIncomplete")}</Label>}
        </div>
    );
}

export type Distribution = Record<"apt" | "rpm" | "sparkle" | "mirrors", boolean>;

export function buildIncomplete(input: Fields["input"], scheduled: boolean, hasTargets: boolean) {
    return !hasTargets || (scheduled && schedule.some(([name]) => !input(name).value.trim()));
}

export function signingIncomplete(input: Fields["input"]) {
    return (
        algorithms.some((name) => !input(name).value.trim() || !input(`${name}-hash`).value.trim())
        || numbers.some(([name]) => !input(name).value)
    );
}

export function BuildSettings({
    settings,
    disabled,
    error,
    input,
    targets,
    enabled,
    onEnable,
    scheduled,
    onSchedule,
    github,
    onGithub,
    selected,
    onTargets,
    prerelease,
    onPrerelease,
    profile,
    projectPath,
    available,
    delivery,
    onDelivery,
    rule,
    onRule,
    lockedRule,
}: Fields & {
    profile: BuildProfile;
    projectPath: string;
    available: Distribution;
    delivery: Distribution;
    onDelivery: (next: Distribution) => void;
    rule: NonNullable<AutomationSettings["versionRule"]>;
    onRule: (rule: NonNullable<AutomationSettings["versionRule"]>) => void;
    lockedRule: boolean;
    targets: TargetDto[];
    selected: string[];
    onTargets: (ids: string[]) => void;
    prerelease: boolean;
    onPrerelease: (value: boolean) => void;
    enabled: boolean;
    onEnable: (value: boolean) => void;
    scheduled: boolean;
    onSchedule: (value: boolean) => void;
    github: boolean;
    onGithub: (value: boolean) => void;
}) {
    const t = useTranslations("Automation");
    const missing = buildIncomplete(
        input,
        scheduled,
        targets.some((target) => selected.includes(target.id)),
    );
    const destinations = [
        ...profile.repositories,
        ...(profile.sparkle && targets.some((target) => target.platform === "macos")
            ? ["sparkle" as const]
            : []),
        "mirrors" as const,
    ];
    const options = {
        apt: { title: "APT", path: "repositories/apt/settings", platform: "linux" },
        rpm: { title: "RPM", path: "repositories/rpm/settings", platform: "linux" },
        sparkle: { title: "Sparkle", path: "sparkle?tab=settings", platform: "macos" },
        mirrors: { title: t("mirrorsTitle"), path: "mirrors", platform: null },
    };
    const versions = { semver: t("semver"), beta: t("beta"), custom: t("custom") };
    const groups = { windows: "Windows", macos: "macOS", linux: "Linux" };
    return (
        <>
            <section
                id="build"
                className="gh-section"
            >
                <Heading
                    title={t("editorBuild")}
                    missing={missing}
                />
                <div className="gh-box gh-box-list">
                    <div className="gh-box-row gh-list-row">
                        <div className="gh-row-content">
                            <strong>
                                {profile.repository} ({profile.ref})
                            </strong>
                            <code className="gh-muted">{profile.workflow}</code>
                        </div>
                        <Link
                            as={ConsoleLink}
                            href={`${projectPath}/settings/repository`}
                        >
                            {t("changeSource")}
                        </Link>
                    </div>
                    {settings?.enabled ? (
                        <div className="gh-box-row">
                            <Label variant="success">{t("editorEnabled")}</Label>
                        </div>
                    ) : (
                        <DialogOptionRow
                            title={t("enabled")}
                            description={t("enabledHint")}
                            checked={enabled}
                            disabled={disabled}
                            onChange={onEnable}
                        />
                    )}
                </div>
                {!lockedRule && (
                    <FormControl disabled={disabled}>
                        <Checkbox
                            checked={scheduled}
                            onChange={(event) => onSchedule(event.target.checked)}
                        />
                        <FormControl.Label>{t("schedule")}</FormControl.Label>
                        <FormControl.Caption>{t("scheduleModeHint")}</FormControl.Caption>
                    </FormControl>
                )}
                {scheduled ? (
                    <>
                        <h3>{t("schedule")}</h3>
                        <div className="gh-form-row">
                            {schedule.map(([name]) => (
                                <FormControl
                                    key={name}
                                    required
                                    disabled={disabled}
                                >
                                    <FormControl.Label>{t(name)}</FormControl.Label>
                                    <TextInput
                                        block
                                        {...input(name)}
                                        type={name === "retention" ? "number" : "text"}
                                        min={name === "retention" ? 2 : undefined}
                                        max={name === "retention" ? 500 : undefined}
                                    />
                                    {error?.field === name && (
                                        <FormControl.Validation variant="error">
                                            {error.message}
                                        </FormControl.Validation>
                                    )}
                                </FormControl>
                            ))}
                        </div>
                        <span className="gh-muted">{t("scheduleHint")}</span>
                    </>
                ) : lockedRule ? (
                    <span className="gh-muted">
                        {t("versionRule")} {versions[rule]}
                    </span>
                ) : (
                    <FormControl disabled={disabled}>
                        <FormControl.Label>{t("versionRule")}</FormControl.Label>
                        <Select
                            value={rule}
                            onChange={(event) => onRule(event.target.value as typeof rule)}
                        >
                            {(["semver", "beta", "custom"] as const).map((rule) => (
                                <Select.Option
                                    key={rule}
                                    value={rule}
                                >
                                    {versions[rule]}
                                </Select.Option>
                            ))}
                        </Select>
                    </FormControl>
                )}
                <div
                    className="gh-section"
                    role="group"
                    aria-label={t("targets")}
                >
                    <h3>{t("targets")}</h3>
                    {(!targets.length || error?.field === "target") && (
                        <div
                            role="alert"
                            tabIndex={-1}
                        >
                            <Banner
                                variant="critical"
                                title={
                                    error?.field === "target" ? error.message : t("missingTarget")
                                }
                            />
                        </div>
                    )}
                    <div className="gh-box gh-box-list">
                        {Object.entries(groups).map(([platform, title]) => {
                            const rows = targets.filter((target) => target.platform === platform);
                            return rows.length ? (
                                <div
                                    key={platform}
                                    className={`gh-box-row ${styles.platform}`}
                                >
                                    <strong>{title}</strong>
                                    <div className={styles.architectures}>
                                        {rows.map((target) => (
                                            <FormControl
                                                key={target.id}
                                                disabled={disabled}
                                            >
                                                <Checkbox
                                                    name="target"
                                                    value={target.id}
                                                    checked={selected.includes(target.id)}
                                                    onChange={(event) =>
                                                        onTargets(
                                                            event.target.checked
                                                                ? [...selected, target.id]
                                                                : selected.filter(
                                                                      (id) => id !== target.id,
                                                                  ),
                                                        )
                                                    }
                                                />
                                                <FormControl.Label>
                                                    <span className={styles.visuallyHidden}>
                                                        {title}{" "}
                                                    </span>
                                                    {target.arch} ({target.packageFormat})
                                                </FormControl.Label>
                                            </FormControl>
                                        ))}
                                    </div>
                                </div>
                            ) : null;
                        })}
                    </div>
                </div>
            </section>
            <section
                id="delivery"
                className="gh-section"
            >
                <Heading
                    title={t("distribution")}
                    missing={false}
                />
                <p className="gh-muted">{t("distributionHint")}</p>
                <div className="gh-box gh-box-list">
                    {!scheduled && profile.github && (
                        <div className="gh-box-row">
                            <div className="gh-section">
                                <FormControl disabled={disabled}>
                                    <Checkbox
                                        checked={github}
                                        onChange={(event) => onGithub(event.target.checked)}
                                    />
                                    <FormControl.Label>GitHub Releases</FormControl.Label>
                                    <FormControl.Caption>{t("githubHint")}</FormControl.Caption>
                                </FormControl>
                                {github && (
                                    <div className={`gh-section ${styles.dependent}`}>
                                        <FormControl disabled={disabled}>
                                            <Checkbox
                                                name="prerelease"
                                                checked={prerelease}
                                                onChange={(event) =>
                                                    onPrerelease(event.target.checked)
                                                }
                                            />
                                            <FormControl.Label>{t("prerelease")}</FormControl.Label>
                                        </FormControl>
                                        {!!profile.followUps?.length && (
                                            <details
                                                open={error?.field === "followUps" || undefined}
                                            >
                                                <summary>{t("followUps")}</summary>
                                                <FormControl disabled={disabled}>
                                                    <FormControl.Label visuallyHidden>
                                                        {t("followUps")}
                                                    </FormControl.Label>
                                                    <Textarea
                                                        block
                                                        {...input("followUps")}
                                                        className={styles.code}
                                                        resize="vertical"
                                                        rows={4}
                                                        spellCheck={false}
                                                    />
                                                    <FormControl.Caption>
                                                        {t("availableFollowUps")}
                                                        <code>{profile.followUps.join(", ")}</code>
                                                        <br />
                                                        {t("followUpsHint", {
                                                            request: "${{ inputs.apiv3_request }}",
                                                        })}
                                                        <br />
                                                        <code>
                                                            {JSON.stringify([
                                                                {
                                                                    workflow: profile.followUps[0],
                                                                    inputs: {},
                                                                },
                                                            ])}
                                                        </code>
                                                    </FormControl.Caption>
                                                    {error?.field === "followUps" && (
                                                        <FormControl.Validation variant="error">
                                                            {error.message}
                                                        </FormControl.Validation>
                                                    )}
                                                </FormControl>
                                            </details>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                    {destinations.map((id) => {
                        const { title, path, platform } = options[id];
                        const eligible =
                            !platform
                            || targets.some(
                                (item) => item.platform === platform && selected.includes(item.id),
                            );
                        const reason = id === "sparkle" ? t("macRequired") : t("linuxRequired");
                        return (
                            <div
                                className="gh-box-row gh-list-row"
                                key={id}
                            >
                                <FormControl
                                    disabled={
                                        disabled || (!delivery[id] && (!eligible || !available[id]))
                                    }
                                >
                                    <Checkbox
                                        checked={delivery[id]}
                                        onChange={(event) =>
                                            onDelivery({
                                                ...delivery,
                                                [id]: event.target.checked,
                                            })
                                        }
                                    />
                                    <FormControl.Label>{title}</FormControl.Label>
                                    <FormControl.Caption>
                                        {eligible
                                            ? available[id]
                                                ? t(`${id}Hint`)
                                                : t("distributionSetup")
                                            : reason}
                                    </FormControl.Caption>
                                </FormControl>
                                <Link
                                    as={ConsoleLink}
                                    href={`${projectPath}/${path}`}
                                    aria-label={t("setupTarget", { title })}
                                >
                                    {t("setup")}
                                </Link>
                            </div>
                        );
                    })}
                </div>
            </section>
        </>
    );
}

function Signer({
    algorithm,
    settings,
    disabled,
    error,
    input,
}: Fields & {
    algorithm: (typeof algorithms)[number];
}) {
    const t = useTranslations("Automation");
    const index = settings?.keys.findIndex((key) => key.algorithm === algorithm) ?? -1;
    const existing = settings?.keys[index];
    const [editing, setEditing] = useState(!existing);
    const hash = `${algorithm}-hash`;
    const invalid = error?.field === algorithm || error?.field === hash;
    const changed =
        existing
        && (input(algorithm).value !== existing.spkiBase64
            || input(hash).value !== settings?.signerTokenHashes[index]);
    const expanded = editing || invalid;
    return (
        <div
            className={styles.signer}
            role="group"
            aria-label={algorithmNames[algorithm]}
        >
            <div className="gh-section-header">
                <div className="gh-row-actions">
                    <h3>{algorithmNames[algorithm]}</h3>
                    {changed && <Label variant="attention">{t("editorUnsaved")}</Label>}
                </div>
                {existing && (
                    <Button
                        size="small"
                        type="button"
                        aria-expanded={expanded}
                        disabled={invalid}
                        onClick={() => setEditing(!expanded)}
                    >
                        {expanded ? t("editorHideKey") : t("editorShowKey")}
                    </Button>
                )}
            </div>
            {existing && (
                <div className="gh-muted">
                    {t("editorFingerprint")}{" "}
                    <code className={styles.fingerprint}>{existing.keyid}</code>
                </div>
            )}
            <div
                hidden={!expanded}
                onFocus={() => setEditing(true)}
            >
                <div className="gh-section">
                    <FormControl
                        required
                        disabled={disabled}
                    >
                        <FormControl.Label>{t("editorPublicKey")}</FormControl.Label>
                        <Textarea
                            block
                            {...input(algorithm)}
                            rows={5}
                            autoComplete="off"
                            spellCheck={false}
                            resize="vertical"
                            className={styles.code}
                        />
                        <FormControl.Caption>{t("editorPublicKeyHint")}</FormControl.Caption>
                        {error?.field === algorithm && (
                            <FormControl.Validation variant="error">
                                {error.message}
                            </FormControl.Validation>
                        )}
                    </FormControl>
                    <FormControl
                        required
                        disabled={disabled}
                    >
                        <FormControl.Label>{t("hash")}</FormControl.Label>
                        <TextInput
                            block
                            {...input(hash)}
                            monospace
                            autoComplete="off"
                            spellCheck={false}
                        />
                        <FormControl.Caption>{t("editorHashHint")}</FormControl.Caption>
                        {error?.field === hash && (
                            <FormControl.Validation variant="error">
                                {error.message}
                            </FormControl.Validation>
                        )}
                    </FormControl>
                </div>
            </div>
        </div>
    );
}

export function SigningSettings(fields: Fields & { staleSparkle: boolean }) {
    const t = useTranslations("Automation");
    const { disabled, error, input, settings } = fields;
    const missing = signingIncomplete(input);
    return (
        <section
            id="signing"
            className="gh-section"
        >
            <Heading
                title={t("settingsSigning")}
                missing={missing}
            />
            <span className="gh-muted">{t("keysHint")}</span>
            {algorithms.map((algorithm) => (
                <Signer
                    key={algorithm}
                    algorithm={algorithm}
                    {...fields}
                />
            ))}
            <h3>{t("policySettings")}</h3>
            <div className={`gh-form-row ${styles.pairs}`}>
                {numbers.map(([name]) => (
                    <FormControl
                        key={name}
                        required
                        disabled={disabled}
                    >
                        <FormControl.Label>{t(name)}</FormControl.Label>
                        <TextInput
                            block
                            type="number"
                            {...input(name)}
                            min={
                                name === "epoch" || name === "policyVersion"
                                    ? (settings?.[name] ?? 1)
                                    : name === "lifetimeHours"
                                      ? 2
                                      : 1
                            }
                            max={name === "lifetimeHours" ? 168 : undefined}
                        />
                        {name === "policyVersion" && fields.staleSparkle && (
                            <FormControl.Caption>{t("sparkleVersionHint")}</FormControl.Caption>
                        )}
                        {error?.field === name && (
                            <FormControl.Validation variant="error">
                                {error.message}
                            </FormControl.Validation>
                        )}
                    </FormControl>
                ))}
            </div>
        </section>
    );
}

export function AccessSettings({
    members,
    owner,
    owners,
    fingerprints,
    onOwner,
    device,
    devices,
    disabled,
    creating,
    input,
    scheduled,
    error,
    onRemove,
    onCreate,
    onAdd,
}: Omit<Fields, "settings"> & {
    members: { id: number; login: string }[];
    owner: number;
    owners: Record<string, number>;
    fingerprints: Record<string, string>;
    onOwner: (id: number) => void;
    device: string;
    devices: string[];
    creating: boolean;
    scheduled: boolean;
    onRemove: (key: string) => void;
    onCreate: () => void;
    onAdd: () => void;
}) {
    const t = useTranslations("Automation");
    const candidate = input("approvers");
    const missing = !scheduled && !devices.length && !candidate.value.trim();
    return (
        <section
            id="access"
            className="gh-section"
        >
            <Heading
                title={t("settingsAccess")}
                missing={missing}
            />
            <div className={styles.deviceHeading}>
                <span className="gh-muted">
                    {scheduled ? t("editorOptionalDevices") : t("missingOwnerKey")}
                </span>
                {(!device || !devices.includes(device)) && (
                    <Button
                        type="button"
                        loading={creating}
                        disabled={disabled}
                        onClick={onCreate}
                    >
                        {device ? t("addDevice") : t("createAndAddDevice")}
                    </Button>
                )}
            </div>
            {!!devices.length && (
                <ul className={styles.devices}>
                    {devices.map((key, index) => (
                        <li
                            key={key}
                            className={styles.device}
                        >
                            <details>
                                <summary>
                                    {key === device
                                        ? t("editorCurrentDevice")
                                        : t("editorDevice", { number: index + 1 })}
                                    {key !== device && owners[key] && (
                                        <span>
                                            {members.find((m) => m.id === owners[key])?.login
                                                ?? owners[key]}
                                        </span>
                                    )}
                                    <code>{fingerprints[key].slice(0, 16)}…</code>
                                </summary>
                                <div className={styles.fingerprint}>
                                    SHA-256 {fingerprints[key]}
                                </div>
                                <code className={styles.fingerprint}>{key}</code>
                            </details>
                            <Button
                                type="button"
                                size="small"
                                variant="danger"
                                disabled={disabled}
                                aria-label={t("editorRemoveDevice", { number: index + 1 })}
                                onClick={() => onRemove(key)}
                            >
                                {t("editorRemove")}
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            {members.length > 1 && (
                <FormControl disabled={disabled}>
                    <FormControl.Label>{t("deviceOwner")}</FormControl.Label>
                    <Select
                        value={String(owner)}
                        onChange={(e) => onOwner(Number(e.target.value))}
                    >
                        {members.map((m) => (
                            <Select.Option
                                key={m.id}
                                value={String(m.id)}
                            >
                                {m.login}
                            </Select.Option>
                        ))}
                    </Select>
                </FormControl>
            )}
            <FormControl disabled={disabled}>
                <FormControl.Label>{t("editorAddPublicKey")}</FormControl.Label>
                <Textarea
                    block
                    {...candidate}
                    rows={3}
                    resize="vertical"
                    className={styles.code}
                    spellCheck={false}
                    autoComplete="off"
                />
                <FormControl.Caption>{t("approversHint")}</FormControl.Caption>
                {error?.field === "approvers" && (
                    <FormControl.Validation variant="error">{error.message}</FormControl.Validation>
                )}
            </FormControl>
            <div>
                <Button
                    type="button"
                    disabled={disabled || !candidate.value.trim()}
                    onClick={onAdd}
                >
                    {t("editorAddToList")}
                </Button>
            </div>
        </section>
    );
}
