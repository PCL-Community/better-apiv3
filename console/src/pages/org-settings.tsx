import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { ApiClientError, post } from "@/lib/api";
import { organizationQuery, type OrganizationResponse } from "@/lib/data";
import { useTranslations } from "@/lib/i18n";
import { queryClient } from "@/lib/query";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, CircleAlertIcon, CopyIcon, InfoIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";

export function OrgSettingsPage() {
    const { orgId = "" } = useParams();
    const { data: org } = useQuery(organizationQuery(orgId));

    if (!org) {
        return <Skeleton className="h-40 w-full" />;
    }
    return (
        <OrgSettingsForm
            key={org.id}
            org={org}
        />
    );
}

function OrgSettingsForm({ org }: { org: OrganizationResponse }) {
    const t = useTranslations("OrgSettings");
    const [name, setName] = useState(org.name);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const canManage = org.role === "owner";
    const dirty = name.trim() !== org.name && name.trim().length > 0;
    const slugHint = t("slugHint")
        .replace(/<[^>]+>/g, "")
        .replace("{slug}", org.slug);

    async function save() {
        setSaving(true);
        setError(null);
        try {
            await post(`/control/organizations/${org.id}/name`, {
                name: name.trim(),
                previous_name: org.name,
                policy_version: org.policy_version,
            });
            await queryClient.invalidateQueries({ queryKey: ["organization", org.id] });
            await queryClient.invalidateQueries({ queryKey: ["account"] });
            toast.add({ title: t("updatedFlash"), type: "success" });
        } catch (caught) {
            setError(caught instanceof ApiClientError ? caught.message : String(caught));
        } finally {
            setSaving(false);
        }
    }

    async function copySlug() {
        try {
            await navigator.clipboard.writeText(org.slug);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setCopied(false);
        }
    }

    return (
        <div className="max-w-3xl space-y-4">
            <h1 className="border-b pb-4 text-xl font-semibold tracking-tight">{t("title")}</h1>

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
                        <Label htmlFor="org-name">{t("nameLabel")}</Label>
                        <Input
                            id="org-name"
                            value={name}
                            disabled={!canManage || saving}
                            onChange={(event) => setName(event.target.value)}
                            placeholder={t("namePlaceholder")}
                        />
                        <p className="text-xs text-muted-foreground">{t("nameCaption")}</p>
                    </div>

                    <div className="divide-y rounded-lg border">
                        <div className="flex items-center justify-between gap-4 px-3 py-2.5">
                            <span className="text-sm text-muted-foreground">{t("slugLabel")}</span>
                            <div className="flex items-center gap-2">
                                <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
                                    {org.slug}
                                </code>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    onClick={() => void copySlug()}
                                    aria-label={t("copySlugAriaLabel")}
                                    title={t("copySlugTitle")}
                                >
                                    {copied ? <CheckIcon /> : <CopyIcon />}
                                </Button>
                            </div>
                        </div>
                        <div className="flex items-center justify-between gap-4 px-3 py-2.5">
                            <span className="text-sm text-muted-foreground">
                                {t("policyVersionLabel")}
                            </span>
                            <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
                                v{org.policy_version}
                            </code>
                        </div>
                    </div>

                    <p className="text-xs text-muted-foreground">{slugHint}</p>

                    {canManage ? (
                        <div className="flex flex-wrap items-center gap-3 border-t pt-4">
                            <Button
                                disabled={!dirty || saving}
                                onClick={() => void save()}
                            >
                                {t("saveButton")}
                            </Button>
                            <span className="text-xs text-muted-foreground">
                                {dirty ? t("unsavedChanges") : t("saveHint")}
                            </span>
                        </div>
                    ) : null}
                </CardContent>
            </Card>
        </div>
    );
}
