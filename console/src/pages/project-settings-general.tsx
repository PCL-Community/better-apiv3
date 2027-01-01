import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { ApiClientError, post } from "@/lib/api";
import { organizationQuery, projectSettingsQuery, type ProjectSettings } from "@/lib/data";
import { useTranslations } from "@/lib/i18n";
import { queryClient } from "@/lib/query";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, CircleAlertIcon, CopyIcon, InfoIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";

export function ProjectSettingsGeneralPage() {
    const { orgId = "", projectId = "" } = useParams();
    const { data: settings } = useQuery(projectSettingsQuery(projectId));
    const { data: org } = useQuery(organizationQuery(orgId));
    if (!settings || !org) {
        return <Skeleton className="h-40 w-full" />;
    }
    return (
        <GeneralForm
            key={settings.id}
            settings={settings}
            orgId={orgId}
            canManage={org.role !== "viewer"}
        />
    );
}

function CopyValue({
    value,
    label,
    copyLabel,
    onCopied,
}: {
    value: string;
    label: string;
    copyLabel: string;
    onCopied: (value: string) => void;
}) {
    const [copied, setCopied] = useState(false);
    return (
        <div className="space-y-2">
            <Label>{label}</Label>
            <div className="flex items-center gap-2">
                <Input
                    value={value}
                    readOnly
                    className="font-mono text-xs"
                />
                <Button
                    variant="outline"
                    size="icon"
                    aria-label={copyLabel}
                    title={copyLabel}
                    onClick={() => {
                        void navigator.clipboard.writeText(value).then(() => {
                            setCopied(true);
                            onCopied(value);
                            setTimeout(() => setCopied(false), 2000);
                        });
                    }}
                >
                    {copied ? <CheckIcon /> : <CopyIcon />}
                </Button>
            </div>
        </div>
    );
}

function GeneralForm({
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
    const [name, setName] = useState(settings.name);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const trimmed = name.trim();
    const dirty = trimmed !== settings.name;
    const valid = trimmed.length > 0;

    async function save() {
        if (!canManage || !dirty || !valid || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await post(`/control/projects/${settings.id}/settings`, {
                revision: settings.revision,
                edit: { kind: "general", name: trimmed },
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
        <form
            className="max-w-2xl space-y-4"
            onSubmit={(event) => {
                event.preventDefault();
                void save();
            }}
        >
            <h1 className="border-b pb-4 text-xl font-semibold tracking-tight">
                {tNav("general")}
            </h1>
            {!canManage ? (
                <Alert className="border-info/40 bg-info/10 text-info">
                    <InfoIcon />
                    <AlertDescription className="text-info">{t("readOnlyBanner")}</AlertDescription>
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
                <CardHeader className="border-b">
                    <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                        <SettingsIcon className="size-4 text-muted-foreground" />
                        {t("basicInfo")}
                    </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4 pt-4">
                    <div className="space-y-2">
                        <Label htmlFor="project-name">{t("nameLabel")}</Label>
                        <Input
                            id="project-name"
                            value={name}
                            maxLength={100}
                            disabled={!canManage || pending}
                            placeholder={t("namePlaceholder")}
                            onChange={(event) => setName(event.target.value)}
                        />
                        {!valid ? (
                            <p className="text-xs text-destructive">{t("nameRequired")}</p>
                        ) : null}
                        <p className="text-xs text-muted-foreground">{t("nameCaption")}</p>
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <CopyValue
                            value={settings.slug}
                            label={t("slugLabel")}
                            copyLabel={t("copySlugAriaLabel")}
                            onCopied={() =>
                                toast.add({
                                    title: tCommon("copied"),
                                    type: "success",
                                    timeout: 2000,
                                })
                            }
                        />
                        <CopyValue
                            value={settings.id}
                            label={t("projectIdLabel")}
                            copyLabel={t("copyId")}
                            onCopied={() =>
                                toast.add({
                                    title: tCommon("copied"),
                                    type: "success",
                                    timeout: 2000,
                                })
                            }
                        />
                    </div>
                    <p className="text-xs text-muted-foreground">{t("slugImmutableHint")}</p>
                    {canManage ? (
                        <div className="flex items-center gap-2 border-t pt-4">
                            <Button
                                type="submit"
                                disabled={!dirty || !valid || pending}
                            >
                                {t("saveButton")}
                            </Button>
                            {dirty ? (
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={pending}
                                    onClick={() => {
                                        setName(settings.name);
                                        setError(null);
                                    }}
                                >
                                    {t("reset")}
                                </Button>
                            ) : null}
                        </div>
                    ) : null}
                </CardContent>
            </Card>
        </form>
    );
}
