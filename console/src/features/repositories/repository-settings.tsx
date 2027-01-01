import { ChevronRightIcon } from "@primer/octicons-react";
import { Banner, Button, FormControl, Link, Textarea, TextInput } from "@primer/react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { CopyButton } from "@/components/copy-button";
import { LabeledToggle } from "@/components/labeled-toggle";
import ConsoleLink from "@/components/router-link";
import { SettingsNavigation } from "@/components/settings-navigation";
import { useDistributionEditor, type ProjectRepoConfigDto } from "@/features/distribution/queries";

import styles from "./repositories.module.css";
import { useRepositoryAction, type RepoFormat } from "./repository-ui";

export function RepositorySettings({
    config,
    canManage,
    format,
    path,
    signerSettings,
}: {
    signerSettings: { channel: string; name: string; json: string }[];
    config?: ProjectRepoConfigDto;
    canManage: boolean;
    format: RepoFormat;
    path: string;
}) {
    const t = useTranslations("Repositories");
    const { pending, run, error } = useRepositoryAction();
    const navigate = useNavigate();
    const edit = useDistributionEditor();
    const search = useLocation({ select: (location) => location.searchStr });
    const apt = format === "apt";
    const signingPath = `${path.slice(0, path.lastIndexOf("/repositories/"))}/settings/signing-keys?usage=`;
    const [saved, setSaved] = useState(false);
    const back = path + search;
    const [enabled, setEnabled] = useState(config?.enabled ?? true);
    const [rawNames, setRawNames] = useState(config?.allowedPackageNames.join("\n") ?? "");
    const [requireSignature, setRequireSignature] = useState(config?.rpmRequirePackageSig ?? true);
    const initial = {
        aptOrigin: config?.aptOrigin ?? "",
        aptLabel: config?.aptLabel ?? "",
        aptComponent: config?.aptComponent ?? "main",
        aptValidUntilDays: String(config?.aptValidUntilDays ?? 14),
        retentionDays: String(config?.retentionDays ?? 30),
        maxVersionsPerChannel: String(config?.maxVersionsPerChannel ?? 5),
    };
    const [fields, setFields] = useState(initial);
    const names = [
        ...new Set(
            rawNames
                .split(/[\n,]+/)
                .map((name) => name.trim())
                .filter(Boolean),
        ),
    ];
    const invalidNames =
        names.length > 32 || names.some((name) => !/^[a-z0-9][a-z0-9+._-]{0,127}$/.test(name));
    const invalidComponent = apt && !/^[a-z0-9][a-z0-9-]{0,31}$/.test(fields.aptComponent.trim());
    const disabled = !canManage || pending || saved;
    const changed =
        enabled !== (config?.enabled ?? true)
        || requireSignature !== (config?.rpmRequirePackageSig ?? true)
        || rawNames !== (config?.allowedPackageNames.join("\n") ?? "")
        || JSON.stringify(fields) !== JSON.stringify(initial);
    const componentChanged = apt && config && fields.aptComponent.trim() !== config.aptComponent;

    const limits = { retentionDays: 365, maxVersionsPerChannel: 50, aptValidUntilDays: 90 };
    const invalidNumber = (key: keyof typeof limits) => {
        const value = Number(fields[key]);
        return !Number.isInteger(value) || value < 1 || value > limits[key];
    };
    const numericFields: (keyof typeof limits)[] = ["retentionDays", "maxVersionsPerChannel"];
    if (apt) {
        numericFields.unshift("aptValidUntilDays");
    }

    async function save() {
        const cleared = config ? "" : undefined;

        await edit.mutateAsync({
            format,
            form: {
                enabled,
                allowedPackageNames: names,
                retentionDays: Number(fields.retentionDays),
                maxVersionsPerChannel: Number(fields.maxVersionsPerChannel),
                ...(apt
                    ? {
                          aptOrigin: fields.aptOrigin.trim() || cleared,
                          aptLabel: fields.aptLabel.trim() || cleared,
                          aptComponent: fields.aptComponent.trim(),
                          aptValidUntilDays: Number(fields.aptValidUntilDays),
                      }
                    : { rpmRequirePackageSig: requireSignature }),
            },
        });
        setSaved(true);
        void navigate({ href: back, replace: true, ignoreBlocker: true });
    }

    const blocked =
        disabled
        || !changed
        || !names.length
        || invalidNames
        || invalidComponent
        || numericFields.some(invalidNumber);
    return (
        <form
            className="gh-form-page"
            onSubmit={(event) => {
                event.preventDefault();
                if (!blocked) {
                    void run(
                        save,
                        t("configSaved", { format: format.toUpperCase() }),
                        t("configSaveFailed"),
                    );
                }
            }}
        >
            <section
                className="gh-section"
                aria-labelledby="repository-format-heading"
            >
                <h2
                    className="gh-section-title"
                    id="repository-format-heading"
                >
                    {t("basics")}
                </h2>
                {!canManage && (
                    <Banner
                        variant="info"
                        title={config ? t("readOnlyBanner") : t("noConfig")}
                    />
                )}
                {(config || canManage) && (
                    <>
                        <div className={styles.setting}>
                            <div className={styles.pair}>
                                <strong>{t("enabledLabel")}</strong>
                                <span className={styles.muted}>
                                    {t(apt ? "aptDesc" : "rpmDesc")}
                                </span>
                            </div>
                            <LabeledToggle
                                id={`repo-${format}-enabled`}
                                label={t("enabledLabel")}
                                checked={enabled}
                                disabled={disabled}
                                onChange={setEnabled}
                            />
                        </div>
                        <FormControl
                            disabled={disabled}
                            required
                        >
                            <FormControl.Label>{t("allowedPackageNamesLabel")}</FormControl.Label>
                            <Textarea
                                block
                                rows={4}
                                resize="vertical"
                                value={rawNames}
                                onChange={(e) => setRawNames(e.target.value)}
                            />
                            {invalidNames ? (
                                <FormControl.Validation variant="error">
                                    {t("invalidNames")}
                                </FormControl.Validation>
                            ) : (
                                <FormControl.Caption>
                                    {t("allowedPackageNamesCaption")}
                                </FormControl.Caption>
                            )}
                        </FormControl>
                        {!apt && (
                            <div className={styles.setting}>
                                {t("rpmRequirePackageSigLabel")}
                                <LabeledToggle
                                    id="repo-rpm-require-sig"
                                    label={t("rpmRequirePackageSigLabel")}
                                    checked={requireSignature}
                                    disabled={disabled}
                                    onChange={setRequireSignature}
                                />
                            </div>
                        )}
                    </>
                )}
            </section>
            {(config || canManage) && (
                <>
                    {apt && (
                        <section
                            className="gh-section"
                            aria-labelledby="repository-index-heading"
                        >
                            <h2
                                className="gh-section-title"
                                id="repository-index-heading"
                            >
                                {t("indexSettings")}
                            </h2>
                            <div className="gh-form-row">
                                {(["aptOrigin", "aptLabel"] as const).map((key) => (
                                    <FormControl
                                        key={key}
                                        disabled={disabled}
                                    >
                                        <FormControl.Label>
                                            {t(`${key}Label` as const)}
                                        </FormControl.Label>
                                        <TextInput
                                            block
                                            value={fields[key]}
                                            maxLength={120}
                                            onChange={(e) =>
                                                setFields({
                                                    ...fields,
                                                    [key]: e.target.value,
                                                })
                                            }
                                        />
                                        <FormControl.Caption>
                                            {t(key === "aptOrigin" ? "originHint" : "labelHint")}
                                        </FormControl.Caption>
                                    </FormControl>
                                ))}
                            </div>
                            <div className="gh-form-row">
                                <FormControl
                                    disabled={disabled}
                                    required
                                >
                                    <FormControl.Label>{t("aptComponentLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        maxLength={32}
                                        value={fields.aptComponent}
                                        onChange={(e) =>
                                            setFields({
                                                ...fields,
                                                aptComponent: e.target.value,
                                            })
                                        }
                                    />
                                    {componentChanged && !invalidComponent && (
                                        <FormControl.Caption>
                                            {t("rebuildWarning")}
                                        </FormControl.Caption>
                                    )}
                                    {invalidComponent && (
                                        <FormControl.Validation variant="error">
                                            {t("invalidComponent")}
                                        </FormControl.Validation>
                                    )}
                                </FormControl>
                                {numberInput("aptValidUntilDays")}
                            </div>
                        </section>
                    )}
                    <section
                        className="gh-section"
                        aria-labelledby="repository-signing-heading"
                    >
                        <h2
                            className="gh-section-title"
                            id="repository-signing-heading"
                        >
                            {t("signing")}
                        </h2>
                        <p className="gh-muted">{t("signingHint")}</p>
                        <div className={`gh-row-actions ${styles.signingLinks}`}>
                            <Link
                                as={ConsoleLink}
                                href={`${signingPath}${apt ? "apt_repo" : "rpm_repo"}`}
                            >
                                {t("repoKeys")}
                            </Link>
                            {!apt && requireSignature && (
                                <Link
                                    as={ConsoleLink}
                                    href={`${signingPath}rpm_package`}
                                >
                                    {t("packageKeys")}
                                </Link>
                            )}
                        </div>
                        {signerSettings.length > 0 && !changed && (
                            <details className={`gh-box ${styles.signerSettings}`}>
                                <summary className="gh-box-header">
                                    <span className="gh-box-title">{t("signerPolicy")}</span>
                                    <ChevronRightIcon />
                                </summary>
                                <p className="gh-muted">{t("signerPolicyHint")}</p>
                                {signerSettings.map((item) => (
                                    <div
                                        key={item.channel}
                                        className="gh-box-row"
                                        role="group"
                                        aria-label={`${item.name} (${item.channel})`}
                                    >
                                        <div className={`gh-row-actions ${styles.signerChannel}`}>
                                            <span>{item.name}</span>
                                            <code className="gh-code">{item.channel}</code>
                                        </div>
                                        <CopyButton
                                            value={item.json}
                                            label={t("copyPolicy")}
                                        />
                                    </div>
                                ))}
                            </details>
                        )}
                    </section>
                    <section
                        className="gh-section"
                        aria-labelledby="repository-retention-heading"
                    >
                        <h2
                            className="gh-section-title"
                            id="repository-retention-heading"
                        >
                            {t("retention")}
                        </h2>
                        <div className="gh-form-row">
                            {numberInput("retentionDays")}
                            {numberInput("maxVersionsPerChannel")}
                        </div>
                    </section>
                </>
            )}
            {error && (
                <Banner
                    variant="critical"
                    title={error}
                />
            )}
            <div className="gh-row-actions">
                {canManage ? (
                    <>
                        <Button
                            variant="primary"
                            type="submit"
                            disabled={blocked}
                            loading={pending}
                        >
                            {t("saveConfig")}
                        </Button>
                        <SettingsNavigation
                            dirty={changed && !saved}
                            pending={pending || saved}
                            onClose={() =>
                                navigate({ href: back, replace: true, ignoreBlocker: true })
                            }
                        />
                    </>
                ) : (
                    <Button onClick={() => navigate({ href: back, replace: true })}>
                        {t("back")}
                    </Button>
                )}
            </div>
        </form>
    );

    function numberInput(key: keyof typeof limits) {
        return (
            <FormControl
                disabled={disabled}
                required
            >
                <FormControl.Label>{t(`${key}Label` as const)}</FormControl.Label>
                <TextInput
                    block
                    type="number"
                    min={1}
                    max={limits[key]}
                    value={fields[key]}
                    onChange={(e) => setFields({ ...fields, [key]: e.target.value })}
                />
                {invalidNumber(key) && (
                    <FormControl.Validation variant="error">
                        {t("range", { max: limits[key] })}
                    </FormControl.Validation>
                )}
            </FormControl>
        );
    }
}
