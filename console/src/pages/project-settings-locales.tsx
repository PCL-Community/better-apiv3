import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { ApiClientError, post } from "@/lib/api";
import { organizationQuery, projectSettingsQuery, type ProjectSettings } from "@/lib/data";
import { localeLabel, MAX_PROJECT_LOCALES, normalizeLocale } from "@/lib/locales";
import { useLocale, useTranslations } from "@/lib/i18n";
import { queryClient } from "@/lib/query";
import { useQuery } from "@tanstack/react-query";
import { CircleAlertIcon, GlobeIcon, InfoIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";

function sameSet(a: string[], b: string[]) {
    if (a.length !== b.length) {
        return false;
    }
    const set = new Set(a);
    return b.every((item) => set.has(item));
}

export function ProjectSettingsLocalesPage() {
    const { orgId = "", projectId = "" } = useParams();
    const { data: settings } = useQuery(projectSettingsQuery(projectId));
    const { data: org } = useQuery(organizationQuery(orgId));
    if (!settings || !org) {
        return <Skeleton className="h-40 w-full" />;
    }
    return (
        <LocalesForm
            key={`${settings.id}-${settings.revision ?? 0}`}
            settings={settings}
            orgId={orgId}
            canManage={org.role === "maintainer" || org.role === "owner"}
        />
    );
}

function LocalesForm({
    settings,
    orgId,
    canManage,
}: {
    settings: ProjectSettings;
    orgId: string;
    canManage: boolean;
}) {
    const t = useTranslations("ProjectSettings");
    const tNav = useTranslations("Nav");
    const tCommon = useTranslations("Common");
    const uiLocale = useLocale();
    const savedDefault = settings.default_locale ?? "zh-CN";
    const savedLocales = settings.locales ?? [savedDefault];
    const [defaultLocale, setDefaultLocale] = useState(savedDefault);
    const [locales, setLocales] = useState(savedLocales);
    const [input, setInput] = useState("");
    const [validate, setValidate] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [removing, setRemoving] = useState<string | null>(null);

    const dirty = defaultLocale !== savedDefault || !sameSet(locales, savedLocales);
    const atLimit = locales.length >= MAX_PROJECT_LOCALES;
    const candidate = normalizeLocale(input);
    const duplicate = candidate ? locales.includes(candidate) : false;
    const invalid = validate && !!input.trim() && !candidate;
    const canAdd = canManage && !pending && !atLimit && !!input.trim() && !duplicate && !!candidate;

    const usage = settings.usage;
    const removingLinked = removing
        ? (usage?.announcements ?? []).filter((item) => item.locale === removing)
        : [];
    const removingDrafts = removing
        ? (usage?.drafts ?? []).filter((item) => item.locales.includes(removing))
        : [];

    function addLocale() {
        if (!canAdd || !candidate) {
            setValidate(true);
            return;
        }
        setValidate(false);
        setLocales([...locales, candidate]);
        setInput("");
    }

    function removeLocale(code: string) {
        if (code === defaultLocale) {
            return;
        }
        setLocales(locales.filter((item) => item !== code));
        setRemoving(null);
    }

    async function save() {
        if (!canManage || !dirty || input.trim() || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await post(`/control/projects/${settings.id}/settings`, {
                revision: settings.revision,
                edit: {
                    kind: "locales",
                    default_locale: defaultLocale,
                    locales,
                },
            });
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ["project-settings", settings.id] }),
                queryClient.invalidateQueries({ queryKey: ["project-overview", settings.id] }),
                queryClient.invalidateQueries({ queryKey: ["organization", orgId] }),
                queryClient.invalidateQueries({ queryKey: ["account"] }),
            ]);
            toast.add({ title: t("updatedFlash"), type: "success" });
        } catch (caught) {
            setError(caught instanceof ApiClientError ? caught.message : t("updateFailed"));
        } finally {
            setPending(false);
        }
    }

    return (
        <div className="max-w-3xl space-y-4">
            <h1 className="border-b pb-4 text-xl font-semibold tracking-tight">
                {tNav("locales")}
            </h1>
            {!canManage ? (
                <Alert className="border-info/40 bg-info/10 text-info">
                    <InfoIcon />
                    <AlertDescription className="text-info">
                        {t("localesPermissionHint")}
                    </AlertDescription>
                </Alert>
            ) : null}
            {error ? (
                <Alert variant="destructive">
                    <CircleAlertIcon />
                    <AlertTitle>{t("updateFailed")}</AlertTitle>
                    <AlertDescription>{error}</AlertDescription>
                </Alert>
            ) : null}

            <Card>
                <CardHeader className="flex flex-row items-center justify-between gap-3 border-b">
                    <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                        <GlobeIcon className="size-4 text-muted-foreground" />
                        {t("localesSectionTitle")}
                    </CardTitle>
                    <div className="flex items-center gap-2">
                        {dirty ? <Badge variant="outline">{t("modifiedBadge")}</Badge> : null}
                        <Badge variant="secondary">
                            {t("localeCount", { count: locales.length })}
                        </Badge>
                    </div>
                </CardHeader>
                <CardContent className="space-y-4 pt-4">
                    <p className="text-xs text-muted-foreground">{t("defaultLocaleCaption")}</p>

                    <div
                        className="divide-y rounded-lg border"
                        role="list"
                        aria-label={t("supportedLocalesLabel")}
                    >
                        {locales.map((code) => {
                            const label = localeLabel(code, uiLocale);
                            const isDefault = code === defaultLocale;
                            return (
                                <div
                                    key={code}
                                    role="listitem"
                                    className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                                >
                                    <div className="flex min-w-0 items-center gap-2">
                                        {label !== code ? (
                                            <span
                                                lang={code}
                                                className="truncate text-sm font-medium"
                                            >
                                                {label}
                                            </span>
                                        ) : null}
                                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                                            {code}
                                        </code>
                                        {isDefault ? (
                                            <Badge variant="outline">
                                                {t("defaultLocaleLabel")}
                                            </Badge>
                                        ) : null}
                                    </div>
                                    {!isDefault && canManage ? (
                                        <div className="flex items-center gap-2">
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                disabled={pending}
                                                aria-label={t("makeDefaultLocale", { code })}
                                                onClick={() => setDefaultLocale(code)}
                                            >
                                                {t("makeDefault")}
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="destructive"
                                                disabled={pending}
                                                aria-label={t("removeLocale", { code })}
                                                onClick={() => {
                                                    if (savedLocales.includes(code)) {
                                                        setRemoving(code);
                                                    } else {
                                                        removeLocale(code);
                                                    }
                                                }}
                                            >
                                                {t("remove")}
                                            </Button>
                                        </div>
                                    ) : null}
                                </div>
                            );
                        })}
                    </div>

                    {canManage ? (
                        <div className="max-w-md space-y-2">
                            <Label htmlFor="locale-code">{t("localeCode")}</Label>
                            <div className="flex gap-2">
                                <Input
                                    id="locale-code"
                                    placeholder="fr-CA"
                                    autoComplete="off"
                                    spellCheck={false}
                                    disabled={pending || atLimit}
                                    value={input}
                                    onChange={(event) => {
                                        setValidate(false);
                                        setInput(event.target.value);
                                    }}
                                    onBlur={() => setValidate(true)}
                                    onKeyDown={(event) => {
                                        if (
                                            event.key === "Enter"
                                            && !event.nativeEvent.isComposing
                                        ) {
                                            event.preventDefault();
                                            addLocale();
                                        }
                                    }}
                                />
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={!canAdd}
                                    onClick={addLocale}
                                >
                                    <PlusIcon />
                                    {t("addLocale")}
                                </Button>
                            </div>
                            {duplicate ? (
                                <p className="text-xs text-destructive">
                                    {t("duplicateLocaleCode", { code: candidate ?? "" })}
                                </p>
                            ) : invalid ? (
                                <p className="text-xs text-destructive">{t("invalidLocaleCode")}</p>
                            ) : (
                                <p className="text-xs text-muted-foreground">
                                    {atLimit
                                        ? t("localeLimit", { count: MAX_PROJECT_LOCALES })
                                        : candidate
                                          ? t("localePreview", {
                                                name: localeLabel(candidate, uiLocale),
                                                code: candidate,
                                            })
                                          : t("localeCodeHint")}
                                </p>
                            )}
                        </div>
                    ) : null}

                    {canManage ? (
                        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                            <Button
                                disabled={!dirty || !!input.trim() || pending}
                                onClick={() => void save()}
                            >
                                {t("saveButton")}
                            </Button>
                            {dirty || input ? (
                                <Button
                                    variant="outline"
                                    disabled={pending}
                                    onClick={() => {
                                        setDefaultLocale(savedDefault);
                                        setLocales(savedLocales);
                                        setInput("");
                                        setError(null);
                                    }}
                                >
                                    {t("reset")}
                                </Button>
                            ) : null}
                            {input.trim() ? (
                                <span className="text-xs text-muted-foreground">
                                    {t("unfinishedLocale")}
                                </span>
                            ) : null}
                        </div>
                    ) : null}
                </CardContent>
            </Card>

            <Dialog
                open={removing !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setRemoving(null);
                    }
                }}
            >
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>
                            {removing ? t("removeTitle", { code: removing }) : null}
                        </DialogTitle>
                        <DialogDescription>
                            {removing && removingLinked.length > 0
                                ? t("announcementUsage", {
                                      count: removingLinked.length,
                                      code: removing,
                                  })
                                : removing && removingDrafts.length > 0
                                  ? t("draftUsage", {
                                        count: removingDrafts.length,
                                        code: removing,
                                    })
                                  : removing
                                    ? t("removeHint", { code: removing })
                                    : null}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setRemoving(null)}
                        >
                            {tCommon("cancel")}
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={() => removing && removeLocale(removing)}
                        >
                            {t("remove")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
