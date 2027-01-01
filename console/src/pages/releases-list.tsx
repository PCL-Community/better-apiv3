import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { plansQuery, projectSettingsQuery, releaseSettingsQuery } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { useLocale, useTranslations } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";

const STATES = ["all", "draft", "processing", "published", "failed", "cancelled"] as const;
type StateFilter = (typeof STATES)[number];

type Row = {
    key: string;
    id: string;
    kind: "draft" | "plan";
    version: string;
    channelId: string;
    channelName: string;
    state: string;
    commit: string | null;
    fileCount: number | null;
    createdAt: string;
    paused: boolean;
    current: boolean;
};

function stateGroup(state: string) {
    if (state === "failed" || state === "cancelled" || state === "published") {
        return state;
    }
    return "processing";
}

export function ReleasesListPage() {
    const { orgId = "", projectId = "" } = useParams();
    const t = useTranslations("ReleaseFlow");
    const tReleases = useTranslations("Releases");
    const tAuto = useTranslations("Automation");
    const locale = useLocale();
    const [params] = useSearchParams();
    const [query, setQuery] = useState(params.get("q") ?? "");
    const [channel, setChannel] = useState(params.get("channel") ?? "all");
    const [state, setState] = useState<StateFilter>(() => {
        const value = params.get("state");
        return STATES.includes(value as StateFilter) ? (value as StateFilter) : "all";
    });

    const { data: plansData, isPending } = useQuery(plansQuery(projectId));
    const { data: settings } = useQuery(projectSettingsQuery(projectId));
    const { data: releaseSettings } = useQuery(releaseSettingsQuery(projectId));

    if (isPending || !plansData) {
        return <Skeleton className="h-40 w-full" />;
    }

    const base = `/admin/organizations/${orgId}/projects/${projectId}`;
    const channelMap = new Map<string, string>();
    for (const item of settings?.channels ?? []) {
        channelMap.set(item.id, item.name);
    }
    for (const item of releaseSettings?.channels ?? []) {
        channelMap.set(item.id, item.name);
    }
    for (const plan of plansData.plans ?? []) {
        channelMap.set(plan.channelId, plan.channelName || channelMap.get(plan.channelId) || "");
    }

    const rows: Row[] = [
        ...(plansData.plans ?? []).map((plan) => ({
            key: `plan-${plan.id}`,
            id: plan.id,
            kind: "plan" as const,
            version: plan.version,
            channelId: plan.channelId,
            channelName: plan.channelName || channelMap.get(plan.channelId) || "—",
            state: plan.state,
            commit: plan.commit ?? null,
            fileCount: plan.fileCount ?? null,
            createdAt: plan.createdAt,
            paused: !!plan.paused,
            current: !!plan.current,
        })),
        ...(plansData.drafts ?? []).map((draft) => ({
            key: `draft-${draft.id}`,
            id: draft.id,
            kind: "draft" as const,
            version: draft.version,
            channelId: draft.channelId,
            channelName: draft.channelName || channelMap.get(draft.channelId) || "—",
            state: "draft",
            commit: null,
            fileCount: null,
            createdAt: draft.createdAt,
            paused: false,
            current: false,
        })),
    ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const search = query.trim().toLowerCase();
    const filtered = rows.filter((row) => {
        if (channel !== "all" && row.channelId !== channel) {
            return false;
        }
        if (state !== "all") {
            const group = row.kind === "draft" ? "draft" : stateGroup(row.state);
            if (group !== state) {
                return false;
            }
        }
        if (
            search
            && !row.version.toLowerCase().includes(search)
            && !(row.commit ?? "").toLowerCase().includes(search)
        ) {
            return false;
        }
        return true;
    });

    function stateLabel(row: Row) {
        if (row.kind === "draft") {
            return tReleases("stateDraft");
        }
        const group = stateGroup(row.state);
        if (group === "published") {
            return tAuto("published");
        }
        if (group === "failed") {
            return tReleases("stateFailed");
        }
        if (group === "cancelled") {
            return tAuto("cancelled");
        }
        return tReleases("stateProcessing");
    }

    const stateLabelOf = (value: StateFilter) => {
        if (value === "all") {
            return tReleases("stateAll");
        }
        if (value === "draft") {
            return tReleases("stateDraft");
        }
        if (value === "processing") {
            return tReleases("stateProcessing");
        }
        if (value === "published") {
            return tAuto("published");
        }
        if (value === "failed") {
            return tReleases("stateFailed");
        }
        return tAuto("cancelled");
    };

    const channelItems: Record<string, string> = {
        all: t("all"),
        ...Object.fromEntries(channelMap.entries()),
    };
    const stateItems: Record<string, string> = Object.fromEntries(
        STATES.map((value) => [value, stateLabelOf(value)]),
    );

    return (
        <div className="space-y-4">
            <h1 className="border-b pb-4 text-xl font-semibold tracking-tight">
                {tReleases("title")}
            </h1>

            <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-56 max-w-full">
                    <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        value={query}
                        maxLength={256}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("search")}
                        aria-label={t("search")}
                        className="pl-8"
                    />
                </div>
                <Select
                    items={channelItems}
                    value={channel}
                    onValueChange={(value) => {
                        if (typeof value === "string") {
                            setChannel(value);
                        }
                    }}
                >
                    <SelectTrigger
                        aria-label={t("channel")}
                        className="w-32"
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent
                        alignItemWithTrigger={false}
                        className="min-w-0"
                    >
                        <SelectItem value="all">{t("all")}</SelectItem>
                        {[...channelMap.entries()].map(([id, name]) => (
                            <SelectItem
                                key={id}
                                value={id}
                            >
                                {name}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Select
                    items={stateItems}
                    value={state}
                    onValueChange={(value) => {
                        if (typeof value === "string") {
                            setState(value as StateFilter);
                        }
                    }}
                >
                    <SelectTrigger
                        aria-label={tReleases("stateFilterAriaLabel")}
                        className="w-32"
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent
                        alignItemWithTrigger={false}
                        className="min-w-0"
                    >
                        {STATES.map((value) => (
                            <SelectItem
                                key={value}
                                value={value}
                            >
                                {stateLabelOf(value)}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Button
                    className="ml-auto"
                    nativeButton={false}
                    render={<Link to={`${base}/releases/new`} />}
                >
                    <PlusIcon />
                    {t("new")}
                </Button>
            </div>

            {filtered.length === 0 ? (
                <Empty className="border border-solid py-10">
                    <EmptyHeader>
                        <EmptyTitle>
                            {rows.length === 0 ? t("empty") : t("emptyFiltered")}
                        </EmptyTitle>
                        <EmptyDescription>
                            {rows.length === 0 ? t("emptyDesc") : tReleases("emptyFilteredDesc")}
                        </EmptyDescription>
                    </EmptyHeader>
                </Empty>
            ) : (
                <div className="overflow-hidden rounded-lg border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>{t("version")}</TableHead>
                                <TableHead>{t("channel")}</TableHead>
                                <TableHead>{t("state")}</TableHead>
                                <TableHead>{t("files")}</TableHead>
                                <TableHead>{t("created")}</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {filtered.map((row) => (
                                <TableRow key={row.key}>
                                    <TableCell>
                                        <Link
                                            to={
                                                row.kind === "draft"
                                                    ? `${base}/releases/new?draft=${row.id}`
                                                    : `${base}/releases/${row.id}`
                                            }
                                            className="font-medium text-link hover:underline"
                                        >
                                            {row.version || t("untitled")}
                                        </Link>
                                        {row.commit ? (
                                            <div className="mt-0.5 text-xs text-muted-foreground">
                                                <code>{row.commit.slice(0, 12)}</code>
                                            </div>
                                        ) : null}
                                    </TableCell>
                                    <TableCell>{row.channelName}</TableCell>
                                    <TableCell>
                                        <div className="flex items-center gap-1.5">
                                            <Badge variant="outline">{stateLabel(row)}</Badge>
                                            {row.kind === "plan" && row.current ? (
                                                <Badge variant="secondary">
                                                    {row.paused ? t("paused") : t("active")}
                                                </Badge>
                                            ) : null}
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        {row.fileCount === null
                                            ? "—"
                                            : t("artifactCount", { count: row.fileCount })}
                                    </TableCell>
                                    <TableCell className="text-sm text-muted-foreground">
                                        {formatDateTime(row.createdAt, locale)}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>
            )}
        </div>
    );
}
