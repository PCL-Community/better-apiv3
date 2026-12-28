import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import {
    getLocaleLabel,
    MAX_PROJECT_LOCALES,
    normalizeProjectLocale,
} from "@/infrastructure/i18n/locales";
import type { projectTranslationUsage } from "@/modules/projects/queries";
import { XIcon } from "@primer/octicons-react";
import { Button, Dialog, FormControl, Label, Link, Select, TextInput } from "@primer/react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

type LocaleSelection = {
    defaultLocale: string;
    supportedLocales: string[];
    input: string;
};

export function ProjectLocaleEditor({
    value,
    onChange,
    disabled,
    creating = false,
    readOnly = false,
    savedLocales = [],
    usage,
    projectPath,
}: {
    value: LocaleSelection;
    onChange: (selection: LocaleSelection) => void;
    disabled: boolean;
    creating?: boolean;
    readOnly?: boolean;
    savedLocales?: string[];
    usage?: Awaited<ReturnType<typeof projectTranslationUsage>>;
    projectPath?: string;
}) {
    const t = useTranslations("ProjectSettings");
    const common = useTranslations("Common");
    const announcement = useTranslations("Announcements");
    const { defaultLocale, supportedLocales, input } = value;
    const [removing, setRemoving] = useState("");
    const linked = usage?.announcements.filter((item) => item.locale === removing) ?? [];
    const drafts = usage?.drafts.filter((item) => item.locales.includes(removing)) ?? [];
    const [validate, setValidate] = useState(false);
    const locales = useMemo(
        () =>
            supportedLocales.map((code) => ({
                code,
                name: getLocaleLabel(code),
            })),
        [supportedLocales],
    );
    const atLimit = supportedLocales.length >= MAX_PROJECT_LOCALES;
    const candidate = normalizeProjectLocale(input);
    const duplicate = candidate && supportedLocales.includes(candidate);
    const invalid = validate && !!input.trim() && !candidate;

    function add() {
        if (disabled || readOnly || atLimit || !input.trim()) {
            return;
        }
        if (!candidate || duplicate) {
            setValidate(true);
            return;
        }
        setValidate(false);
        onChange({ ...value, input: "", supportedLocales: [...supportedLocales, candidate] });
    }

    function remove(code: string) {
        if (disabled || readOnly || code === defaultLocale) {
            return;
        }
        setRemoving("");
        onChange({ ...value, supportedLocales: supportedLocales.filter((item) => item !== code) });
    }

    const inputField = (
        <FormControl disabled={disabled || atLimit}>
            <FormControl.Label>{t("localeCode")}</FormControl.Label>
            <TextInput
                block
                name="localeCode"
                placeholder="fr-CA"
                autoComplete="off"
                spellCheck={false}
                value={input}
                onChange={(event) => {
                    setValidate(false);
                    onChange({ ...value, input: event.target.value });
                }}
                onBlur={() => setValidate(true)}
                onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        add();
                    }
                }}
                trailingAction={
                    <TextInput.Action
                        type="button"
                        disabled={disabled || atLimit || !input.trim() || !!duplicate}
                        onClick={add}
                    >
                        {t("addLocale")}
                    </TextInput.Action>
                }
            />
            {duplicate ? (
                <FormControl.Validation variant="error">
                    {t("duplicateLocaleCode", { code: candidate })}
                </FormControl.Validation>
            ) : invalid ? (
                <FormControl.Validation variant="error">
                    {t("invalidLocaleCode")}
                </FormControl.Validation>
            ) : (
                <FormControl.Caption>
                    {atLimit
                        ? t("localeLimit", { count: MAX_PROJECT_LOCALES })
                        : candidate
                          ? t("localePreview", { name: getLocaleLabel(candidate), code: candidate })
                          : t("localeCodeHint")}
                </FormControl.Caption>
            )}
        </FormControl>
    );

    if (creating) {
        return (
            <div className="gh-dialog-section">
                <div className="dialog-grid-2">
                    <FormControl disabled={disabled}>
                        <FormControl.Label>{t("defaultLocaleLabel")}</FormControl.Label>
                        <Select
                            block
                            name="defaultLocale"
                            value={defaultLocale}
                            onChange={(event) =>
                                onChange({
                                    ...value,
                                    defaultLocale: event.target.value,
                                })
                            }
                        >
                            {locales.map(({ code, name }) => (
                                <Select.Option
                                    key={code}
                                    value={code}
                                >
                                    {name === code ? code : `${name} (${code})`}
                                </Select.Option>
                            ))}
                        </Select>
                        <FormControl.Caption>{t("defaultLocaleCaption")}</FormControl.Caption>
                    </FormControl>
                    {inputField}
                </div>
                <div
                    className="gh-dialog-preset-row"
                    role="group"
                    aria-label={t("supportedLocalesLabel")}
                >
                    {locales.map(({ code, name }) =>
                        code === defaultLocale ? (
                            <Label
                                key={code}
                                variant="accent"
                                size="large"
                            >
                                {code} ({t("defaultTag")})
                            </Label>
                        ) : (
                            <Button
                                key={code}
                                type="button"
                                size="small"
                                trailingVisual={XIcon}
                                aria-label={t("removeLocale", { code })}
                                title={name}
                                disabled={disabled}
                                onClick={() => remove(code)}
                            >
                                {code}
                            </Button>
                        ),
                    )}
                </div>
            </div>
        );
    }

    const usageDetails = removing && (
        <div className="gh-dialog-section">
            {linked.length > 0 && (
                <>
                    <p>{t("announcementUsage", { code: removing, count: linked.length })}</p>
                    <div className="gh-box">
                        {linked.map((item) => (
                            <div
                                key={item.id}
                                className="gh-box-row gh-list-row"
                            >
                                <Link
                                    href={`${projectPath}/announcements/${item.id}?locale=${removing}`}
                                    onClick={() => setRemoving("")}
                                    style={{ overflowWrap: "anywhere" }}
                                >
                                    {item.title}
                                </Link>
                                <Label>
                                    {announcement(
                                        item.state === "published"
                                            ? "statePublished"
                                            : item.state === "archived"
                                              ? "stateArchived"
                                              : "stateDraft",
                                    )}
                                </Label>
                            </div>
                        ))}
                    </div>
                </>
            )}
            {drafts.length > 0 && (
                <>
                    <p>{t("draftUsage", { code: removing, count: drafts.length })}</p>
                    <div className="gh-box">
                        {drafts.map((item) => (
                            <div
                                key={item.id}
                                className="gh-box-row gh-list-row"
                            >
                                <Link
                                    href={`${projectPath}/releases/new?draft=${item.id}`}
                                    onClick={() => setRemoving("")}
                                    style={{ overflowWrap: "anywhere" }}
                                >
                                    {item.version || t("draftVersion")} ({item.channel})
                                </Link>
                            </div>
                        ))}
                    </div>
                </>
            )}
        </div>
    );

    return (
        <>
            <div
                className="gh-box"
                role="list"
                aria-label={t("supportedLocalesLabel")}
            >
                {locales.map(({ code, name }) => (
                    <div
                        className="gh-box-row gh-list-row"
                        key={code}
                        role="listitem"
                    >
                        <div className="gh-row-actions">
                            {name !== code && <strong lang={code}>{name}</strong>}
                            <code className="gh-code">{code}</code>
                            {code === defaultLocale && (
                                <Label variant="accent">{t("defaultLocaleLabel")}</Label>
                            )}
                        </div>
                        {code !== defaultLocale && !readOnly && (
                            <div className="gh-row-actions">
                                <Button
                                    type="button"
                                    size="small"
                                    disabled={disabled}
                                    aria-label={t("makeDefaultLocale", { code })}
                                    onClick={() => onChange({ ...value, defaultLocale: code })}
                                >
                                    {t("makeDefault")}
                                </Button>
                                <Button
                                    type="button"
                                    size="small"
                                    variant="danger"
                                    disabled={disabled}
                                    aria-label={t("removeLocale", { code })}
                                    onClick={() =>
                                        savedLocales.includes(code)
                                            ? setRemoving(code)
                                            : remove(code)
                                    }
                                >
                                    {t("remove")}
                                </Button>
                            </div>
                        )}
                    </div>
                ))}
            </div>
            {!readOnly && <div style={{ maxWidth: 480, minWidth: 0 }}>{inputField}</div>}
            {!readOnly && removing && linked.length > 0 && (
                <Dialog
                    title={t("translationsInUse", { code: removing })}
                    width="medium"
                    onClose={() => setRemoving("")}
                    footerButtons={[
                        {
                            content: common("close"),
                            onClick: () => setRemoving(""),
                        },
                    ]}
                >
                    {usageDetails}
                </Dialog>
            )}
            {!readOnly && removing && !linked.length && (
                <ConfirmDialog
                    title={t("removeTitle", { code: removing })}
                    width="medium"
                    confirmLabel={t("remove")}
                    onCancel={() => setRemoving("")}
                    onConfirm={() => remove(removing)}
                >
                    {drafts.length ? usageDetails : t("removeHint", { code: removing })}
                </ConfirmDialog>
            )}
        </>
    );
}
