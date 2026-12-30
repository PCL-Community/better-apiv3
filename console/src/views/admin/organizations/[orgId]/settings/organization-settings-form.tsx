"use client";

import { useFlash } from "@/components/admin/flash";
import { SettingsNavigation } from "@/components/admin/settings-navigation";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import type { OrganizationDto } from "@/client/types";
import { CopyIcon, GearIcon } from "@primer/octicons-react";
import { Banner, Button, FormControl, IconButton, Label, Text, TextInput } from "@primer/react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/client/navigation";
import { useState } from "react";

export function OrganizationSettingsForm({
    organization,
    canManage,
}: {
    organization: OrganizationDto;
    canManage: boolean;
}) {
    const t = useTranslations("OrgSettings");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const router = useRouter();
    const { showFlash } = useFlash();
    const [name, setName] = useState(organization.name);
    const [savedName, setSavedName] = useState(organization.name);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const trimmedName = name.trim();
    const isDirty = trimmedName !== savedName;
    const disabled = pending || !canManage || trimmedName.length === 0 || !isDirty;

    return (
        <form
            className="gh-settings-stack"
            onSubmit={async (event) => {
                event.preventDefault();
                if (disabled) {
                    return;
                }

                setPending(true);
                setError(null);
                try {
                    const updated = await apiFetch<OrganizationDto>(
                        `/control/organizations/${organization.id}/name`,
                        {
                            method: "POST",
                            body: JSON.stringify({
                                name: trimmedName,
                                previous_name: savedName,
                                policy_version: organization.policyVersion,
                            }),
                        },
                    );
                    setName(updated.name);
                    setSavedName(updated.name);
                    showFlash(t("updatedFlash"), "success");
                    router.refresh();
                } catch (submitError) {
                    setError(localizeApiError(submitError, tApiErrors, t("updateFailed")));
                } finally {
                    setPending(false);
                }
            }}
        >
            {error ? (
                <Banner
                    variant="critical"
                    title={error}
                />
            ) : null}
            {canManage ? null : (
                <Banner
                    variant="info"
                    title={t("readOnlyBanner")}
                />
            )}

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <GearIcon size={16} />
                        <span>{t("basicInfo")}</span>
                    </span>
                    {isDirty ? <Label variant="attention">{t("unsavedChanges")}</Label> : null}
                </div>
                <div className="gh-box-body">
                    <FormControl disabled={!canManage || pending}>
                        <FormControl.Label>{t("nameLabel")}</FormControl.Label>
                        <TextInput
                            block
                            value={name}
                            maxLength={100}
                            placeholder={t("namePlaceholder")}
                            onChange={(event) => setName(event.target.value)}
                        />
                        <FormControl.Caption>{t("nameCaption")}</FormControl.Caption>
                    </FormControl>

                    <div className="gh-dialog-summary">
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("slugLabel")}</span>
                            <span
                                className="gh-dialog-kv-value"
                                style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                            >
                                <code className="gh-code">{organization.slug}</code>
                                <IconButton
                                    aria-label={t("copySlugAriaLabel")}
                                    title={t("copySlugTitle")}
                                    icon={CopyIcon}
                                    size="small"
                                    variant="invisible"
                                    onClick={async () => {
                                        if (await copyText(organization.slug)) {
                                            showFlash(t("slugCopiedFlash"), "success");
                                        } else {
                                            showFlash(tCommon("copyFailed"), "danger");
                                        }
                                    }}
                                />
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("policyVersionLabel")}</span>
                            <span className="gh-dialog-kv-value">
                                <code className="gh-code">v{organization.policyVersion}</code>
                            </span>
                        </div>
                    </div>
                    <Text
                        size="small"
                        style={{ color: "var(--fgColor-muted)" }}
                    >
                        {t.rich("slugHint", {
                            slug: organization.slug,
                            code: (chunks) => <code className="gh-code">{chunks}</code>,
                        })}
                    </Text>
                </div>
                {canManage ? (
                    <div className="gh-box-footer">
                        <SettingsNavigation
                            dirty={isDirty}
                            pending={pending}
                        />
                        <Text
                            size="small"
                            style={{ color: "var(--fgColor-muted)" }}
                        >
                            {t("saveHint")}
                        </Text>
                        <Button
                            type="submit"
                            variant="primary"
                            size="small"
                            disabled={disabled}
                            loading={pending}
                        >
                            {t("saveButton")}
                        </Button>
                    </div>
                ) : null}
            </section>
        </form>
    );
}
