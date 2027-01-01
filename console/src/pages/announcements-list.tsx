import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { ApiClientError, post } from "@/lib/api";
import { announcementsQuery, organizationQuery, projectSettingsQuery } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { useLocale, useTranslations } from "@/lib/i18n";
import { queryClient } from "@/lib/query";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";

const STATES = ["all", "draft", "published", "archived"] as const;
type StateFilter = (typeof STATES)[number];

export function AnnouncementsListPage() {
    const { orgId = "", projectId = "" } = useParams();
    const t = useTranslations("Announcements");
    const tCommon = useTranslations("Common");
    const locale = useLocale();
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const [state, setState] = useState<StateFilter>(() => {
        const value = params.get("state");
        return STATES.includes(value as StateFilter) ? (value as StateFilter) : "all";
    });
    const [query, setQuery] = useState(params.get("search") ?? "");
    const [creating, setCreating] = useState(false);

    const { data: items, isPending } = useQuery(announcementsQuery(projectId));
    const { data: settings } = useQuery(projectSettingsQuery(projectId));
    const { data: org } = useQuery(organizationQuery(orgId));

    if (isPending || !items) {
        return <Skeleton className="h-40 w-full" />;
    }

    const base = `/admin/organizations/${orgId}/projects/${projectId}`;
    const defaultLocale = settings?.default_locale ?? "zh-CN";
    const supportedCount = settings?.locales?.length ?? 0;
    const canManage = org ? org.role !== "viewer" : false;
    const search = query.trim().toLowerCase();
    const filtered = items.filter((item) => {
        if (state !== "all" && item.state !== state) {
            return false;
        }
        if (!search) {
            return true;
        }
        return item.translations.some((translation) =>
            translation.title.toLowerCase().includes(search),
        );
    });

    async function createAnnouncement() {
        if (creating) {
            return;
        }
        setCreating(true);
        try {
            const created = await post<{ id: string }>(`/control/projects/${projectId}/content`, {
                kind: "create_announcement",
                settings: {},
            });
            await queryClient.invalidateQueries({ queryKey: ["announcements", projectId] });
            navigate(`${base}/announcements/${created.id}`);
        } catch (error) {
            toast.add({
                title:
                    error instanceof ApiClientError
                        ? error.message
                        : tCommon("createAnnouncementFailed"),
                type: "error",
            });
        } finally {
            setCreating(false);
        }
    }

    function stateLabel(value: string) {
        if (value === "published") {
            return t("statePublished");
        }
        if (value === "archived") {
            return t("stateArchived");
        }
        return t("stateDraft");
    }

    function stateTone(value: string) {
        if (value === "published") {
            return "border-primary/50 text-link";
        }
        if (value === "archived") {
            return "text-muted-foreground";
        }
        return "border-amber-500/40 text-amber-600 dark:text-amber-400";
    }

    return (
        <div className="space-y-4">
            <h1 className="border-b pb-4 text-xl font-semibold tracking-tight">{t("title")}</h1>

            <div className="flex flex-wrap items-center gap-2">
                <Tabs
                    value={state}
                    onValueChange={(value) => {
                        if (typeof value === "string") {
                            setState(value as StateFilter);
                        }
                    }}
                >
                    <TabsList aria-label={t("stateFilterAriaLabel")}>
                        <TabsTrigger value="all">{t("stateAll")}</TabsTrigger>
                        <TabsTrigger value="draft">{t("stateDraft")}</TabsTrigger>
                        <TabsTrigger value="published">{t("statePublished")}</TabsTrigger>
                        <TabsTrigger value="archived">{t("stateArchived")}</TabsTrigger>
                    </TabsList>
                </Tabs>
                <div className="relative w-64 max-w-full">
                    <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("searchPlaceholder")}
                        aria-label={t("searchPlaceholder")}
                        className="pl-8"
                    />
                </div>
                {canManage ? (
                    <Button
                        className="ml-auto"
                        disabled={creating}
                        onClick={() => void createAnnouncement()}
                    >
                        <PlusIcon />
                        {tCommon("createAnnouncement")}
                    </Button>
                ) : null}
            </div>

            {filtered.length === 0 ? (
                <Empty className="border border-solid py-10">
                    <EmptyHeader>
                        <EmptyTitle>
                            {items.length === 0 ? t("emptyTitle") : t("emptyFilteredTitle")}
                        </EmptyTitle>
                        <EmptyDescription>
                            {items.length === 0 ? t("emptyDesc") : t("emptyFilteredDesc")}
                        </EmptyDescription>
                    </EmptyHeader>
                </Empty>
            ) : (
                <div className="overflow-hidden rounded-lg border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>{t("colTitle")}</TableHead>
                                <TableHead>{t("colState")}</TableHead>
                                <TableHead>{t("colCoverage")}</TableHead>
                                <TableHead>{t("colPinned")}</TableHead>
                                <TableHead>{t("colUpdatedAt")}</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {filtered.map((item) => {
                                const title =
                                    item.title
                                    ?? item.translations.find(
                                        (translation) => translation.locale === defaultLocale,
                                    )?.title
                                    ?? null;
                                return (
                                    <TableRow key={item.id}>
                                        <TableCell>
                                            <Link
                                                to={`${base}/announcements/${item.id}`}
                                                className="inline-flex flex-wrap items-center gap-2 font-medium text-link hover:underline"
                                            >
                                                {title ?? t("missingDefaultContent")}
                                                {title ? null : (
                                                    <Badge
                                                        variant="outline"
                                                        className="border-amber-500/40 text-amber-600 dark:text-amber-400"
                                                    >
                                                        {t("missingDefaultBadge")}
                                                    </Badge>
                                                )}
                                            </Link>
                                        </TableCell>
                                        <TableCell>
                                            <Badge
                                                variant="outline"
                                                className={stateTone(item.state)}
                                            >
                                                {stateLabel(item.state)}
                                            </Badge>
                                        </TableCell>
                                        <TableCell>
                                            {item.translations.length} / {supportedCount}
                                        </TableCell>
                                        <TableCell>{item.pinned ? t("yes") : t("no")}</TableCell>
                                        <TableCell className="text-sm text-muted-foreground">
                                            {formatDateTime(item.updated_at, locale)}
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                </div>
            )}
        </div>
    );
}
