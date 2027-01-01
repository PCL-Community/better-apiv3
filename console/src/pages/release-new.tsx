import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { MarkdownCell } from "@/components/nteract/markdown-cell";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { ApiClientError, post } from "@/lib/api";
import {
    plansQuery,
    projectSettingsQuery,
    releaseSettingsQuery,
    type ProjectSettings,
    type ReleaseDraftRow,
    type ReleaseSettings,
} from "@/lib/data";
import { composeReleaseNotes, hasReleaseNotes, splitReleaseNotes } from "@/lib/release-notes";
import { useTranslations } from "@/lib/i18n";
import { queryClient } from "@/lib/query";
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";

export function ReleaseNewPage() {
    const { orgId = "", projectId = "" } = useParams();
    const [params] = useSearchParams();
    const draftId = params.get("draft") ?? undefined;
    const { data: settings } = useQuery(projectSettingsQuery(projectId));
    const { data: releaseSettings } = useQuery(releaseSettingsQuery(projectId));
    const { data: plansData, isPending } = useQuery(plansQuery(projectId));

    if (isPending || !settings || !releaseSettings || !plansData) {
        return <Skeleton className="h-60 w-full" />;
    }

    const draft = draftId ? plansData.drafts?.find((item) => item.id === draftId) : undefined;
    return (
        <ReleaseForm
            key={projectId}
            orgId={orgId}
            projectId={projectId}
            settings={settings}
            releaseSettings={releaseSettings}
            draft={draft}
        />
    );
}

function ReleaseForm({
    orgId,
    projectId,
    settings,
    releaseSettings,
    draft,
}: {
    orgId: string;
    projectId: string;
    settings: ProjectSettings;
    releaseSettings: ReleaseSettings;
    draft?: ReleaseDraftRow;
}) {
    const t = useTranslations("ReleaseFlow");
    const tCommon = useTranslations("Common");
    const navigate = useNavigate();
    const base = `/admin/organizations/${orgId}/projects/${projectId}`;
    const channels = releaseSettings.channels ?? [];
    const defaultLocale = settings.default_locale ?? "zh-CN";
    const initialNotes = draft?.translations?.[defaultLocale] ?? "";
    const initial = splitReleaseNotes(initialNotes);

    const [channelId, setChannelId] = useState(() => draft?.channelId ?? channels[0]?.id ?? "");
    const [version, setVersion] = useState(draft?.version ?? "");
    const [description, setDescription] = useState(initial.description);
    const [markdown, setMarkdown] = useState(initial.markdown);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [saved, setSaved] = useState<{ id: string; revision: number } | null>(() =>
        draft ? { id: draft.id, revision: draft.revision ?? 0 } : null,
    );

    const effectiveChannelId = channelId || channels[0]?.id || "";
    const channel = channels.find((item) => item.id === effectiveChannelId);
    const channelEnabled = !!channel?.policy?.enabled && !channel.policy.schedule;

    const channelItems: Record<string, string> = Object.fromEntries(
        channels.map((item) => [item.id, `${item.name} (${item.slug})`]),
    );

    async function saveDraft() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const notes = composeReleaseNotes(description, markdown);
            const translations: Record<string, string> = {};
            if (hasReleaseNotes(notes)) {
                translations[defaultLocale] = notes;
            }
            const current = saved ?? draft;
            const input = {
                id: current?.id ?? crypto.randomUUID(),
                revision: current?.revision ?? 0,
                channelId: effectiveChannelId,
                locales: settings.locales ?? [defaultLocale],
                version: version.trim(),
                versionCode: draft?.versionCode ?? null,
                translations,
            };
            const result = await post<{ id: string; revision: number }>(
                `/control/projects/${projectId}/drafts`,
                { kind: "save", draft: input },
            );
            setSaved({ id: result.id, revision: result.revision });
            toast.add({ title: t("saved"), type: "success" });
            await queryClient.invalidateQueries({ queryKey: ["plans", projectId] });
            if (!draft) {
                navigate(`${base}/releases/new?draft=${result.id}`, { replace: true });
            }
        } catch (caught) {
            setError(caught instanceof ApiClientError ? caught.message : t("failed"));
        } finally {
            setPending(false);
        }
    }

    async function refreshSettings() {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["release-settings", projectId] }),
            queryClient.invalidateQueries({ queryKey: ["project-settings", projectId] }),
        ]);
    }

    return (
        <div className="space-y-5">
            <h1 className="border-b pb-4 text-xl font-semibold tracking-tight">{t("new")}</h1>

            {error ? (
                <Alert variant="destructive">
                    <AlertTitle>{t("failed")}</AlertTitle>
                    <AlertDescription>{error}</AlertDescription>
                </Alert>
            ) : null}

            <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                    <Label>
                        {t("channel")} <span className="text-destructive">*</span>
                    </Label>
                    <Select
                        items={channelItems}
                        value={effectiveChannelId}
                        onValueChange={(value) => {
                            if (typeof value === "string") {
                                setChannelId(value);
                            }
                        }}
                    >
                        <SelectTrigger className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent
                            alignItemWithTrigger={false}
                            className="min-w-0"
                        >
                            {channels.map((item) => (
                                <SelectItem
                                    key={item.id}
                                    value={item.id}
                                >
                                    {item.name} ({item.slug})
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
                <div className="space-y-2">
                    <Label htmlFor="release-version">
                        {t("version")} <span className="text-destructive">*</span>
                    </Label>
                    <Input
                        id="release-version"
                        placeholder="2.15.2"
                        value={version}
                        disabled={pending}
                        onChange={(event) => setVersion(event.target.value)}
                    />
                </div>
            </div>

            {channel && !channelEnabled ? (
                <Alert className="border-warning/40 bg-warning/10 p-3 text-warning">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="flex items-center gap-2 font-medium text-warning">
                            <TriangleAlertIcon className="size-4 shrink-0" />
                            {t("disabled")}
                        </span>
                        <div className="flex flex-wrap items-center gap-4 text-warning">
                            <Link
                                to={`${base}/channels/${effectiveChannelId}`}
                                className="inline-flex items-center gap-1 text-link underline-offset-2 hover:underline"
                            >
                                {t("configure")}
                                <ExternalLinkIcon className="size-3.5" />
                            </Link>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => void refreshSettings()}
                            >
                                <RefreshCwIcon />
                                {t("refreshSettings")}
                            </Button>
                        </div>
                    </div>
                </Alert>
            ) : null}

            <div className="space-y-2">
                <h2 className="text-lg font-semibold">{t("releaseText")}</h2>
                <Label htmlFor="release-description">{t("description")}</Label>
                <Textarea
                    id="release-description"
                    rows={4}
                    value={description}
                    disabled={pending}
                    onChange={(event) => setDescription(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t("descriptionHint")}</p>
            </div>

            <div className="space-y-2">
                <Label>{t("notes")}</Label>
                <div className="rounded-lg border">
                    <MarkdownCell
                        cell={{ id: "release-notes", source: markdown }}
                        onUpdateSource={setMarkdown}
                        placeholder={t("markdown")}
                    />
                </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                <Button
                    variant="outline"
                    nativeButton={false}
                    render={<Link to={`${base}/releases`} />}
                >
                    {tCommon("cancel")}
                </Button>
                <div className="flex items-center gap-2">
                    <Button
                        variant="outline"
                        disabled={pending}
                        onClick={() => void saveDraft()}
                    >
                        {t("save")}
                    </Button>
                    <Button
                        disabled={pending || !channelEnabled || !version.trim()}
                        title={!channelEnabled ? t("disabled") : undefined}
                    >
                        {t("publish")}
                    </Button>
                </div>
            </div>
        </div>
    );
}
