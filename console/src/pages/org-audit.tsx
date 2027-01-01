import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { apiFetch } from "@/lib/api";
import type { ResultOf } from "@/lib/contract";
import { useLocale, useTranslations } from "@/lib/i18n";
import { formatDateTime } from "@/lib/format";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { CircleAlertIcon, CopyIcon, EyeIcon } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";

type AuditItem = {
    id: number;
    created_at: string;
    action: string;
    actor_name: string | null;
    target_type: string | null;
    target_id: string | null;
    details: unknown;
};

type AuditPage = {
    items: AuditItem[];
    next_cursor: number | null;
};

function targetLabel(item: AuditItem): string | null {
    if (item.target_type && item.target_id) {
        return `${item.target_type}:${item.target_id}`;
    }
    return item.target_type ?? item.target_id ?? null;
}

function auditCopyLine(
    item: AuditItem,
    labels: { time: string; action: string; actor: string; target: string; details: string },
    systemActor: string,
): string {
    return [
        `${labels.time}: ${item.created_at}`,
        `${labels.action}: ${item.action}`,
        `${labels.actor}: ${item.actor_name ?? systemActor}`,
        `${labels.target}: ${targetLabel(item) ?? "—"}`,
        `${labels.details}: ${JSON.stringify(item.details ?? {})}`,
    ].join("\n");
}

export function OrgAuditPage() {
    const { orgId = "" } = useParams();
    const t = useTranslations("Audit");
    const tCommon = useTranslations("Common");
    const locale = useLocale();
    const [action, setAction] = useState("");
    const [targetType, setTargetType] = useState("");
    const [applied, setApplied] = useState({ action: "", targetType: "" });
    const [selected, setSelected] = useState<AuditItem | null>(null);

    const query = useInfiniteQuery({
        queryKey: ["audit", orgId, applied.action, applied.targetType],
        initialPageParam: null as number | null,
        queryFn: ({ pageParam }) => {
            const params = new URLSearchParams({ limit: "50" });
            if (applied.action) {
                params.set("action", applied.action);
            }
            if (applied.targetType) {
                params.set("targetType", applied.targetType);
            }
            if (pageParam) {
                params.set("cursor", String(pageParam));
            }
            return apiFetch<ResultOf<"auditLog">>(
                `/control/organizations/${orgId}/audit?${params.toString()}`,
            ) as Promise<unknown> as Promise<AuditPage>;
        },
        getNextPageParam: (last) => last.next_cursor ?? undefined,
        placeholderData: keepPreviousData,
    });

    const items = query.data?.pages.flatMap((page) => page.items) ?? [];

    return (
        <div className="space-y-4">
            <h1 className="border-b pb-4 text-xl font-semibold tracking-tight">{t("title")}</h1>
            <form
                className="flex flex-wrap gap-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    setApplied({ action: action.trim(), targetType: targetType.trim() });
                }}
            >
                <Input
                    value={action}
                    onChange={(event) => setAction(event.target.value)}
                    placeholder={t("actionFilterPlaceholder")}
                    aria-label={t("actionFilterAriaLabel")}
                    className="max-w-xs"
                />
                <Input
                    value={targetType}
                    onChange={(event) => setTargetType(event.target.value)}
                    placeholder={t("targetTypeFilterPlaceholder")}
                    aria-label={t("targetTypeFilterAriaLabel")}
                    className="max-w-xs"
                />
                <Button
                    type="submit"
                    variant="outline"
                >
                    {t("filter")}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                        setAction("");
                        setTargetType("");
                        setApplied({ action: "", targetType: "" });
                    }}
                >
                    {t("clearFilters")}
                </Button>
            </form>

            {query.error ? (
                <Alert variant="destructive">
                    <CircleAlertIcon />
                    <AlertDescription>{query.error.message}</AlertDescription>
                </Alert>
            ) : null}

            {items.length === 0 && !query.isPending ? (
                <Empty className="border">
                    <EmptyHeader>
                        <EmptyTitle>{t("emptyTitle")}</EmptyTitle>
                        <EmptyDescription>{t("emptyDesc")}</EmptyDescription>
                    </EmptyHeader>
                </Empty>
            ) : (
                <div className="rounded-lg border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>{t("colTime")}</TableHead>
                                <TableHead>{t("colAction")}</TableHead>
                                <TableHead>{t("colActor")}</TableHead>
                                <TableHead>{t("colTarget")}</TableHead>
                                <TableHead className="text-right">{t("colActions")}</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {items.map((item) => (
                                <TableRow key={item.id}>
                                    <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                                        {formatDateTime(item.created_at, locale)}
                                    </TableCell>
                                    <TableCell>
                                        <code className="text-xs">{item.action}</code>
                                    </TableCell>
                                    <TableCell className="text-sm">
                                        {item.actor_name ?? t("systemActor")}
                                    </TableCell>
                                    <TableCell>
                                        {targetLabel(item) ? (
                                            <code className="rounded bg-muted px-1.5 py-0.5 text-xs break-all">
                                                {targetLabel(item)}
                                            </code>
                                        ) : (
                                            <span className="text-sm text-muted-foreground">—</span>
                                        )}
                                    </TableCell>
                                    <TableCell className="text-right whitespace-nowrap">
                                        <div className="flex justify-end gap-1">
                                            <Button
                                                variant="ghost"
                                                size="icon-sm"
                                                aria-label={t("showMetadata")}
                                                title={t("showMetadata")}
                                                onClick={() => setSelected(item)}
                                            >
                                                <EyeIcon />
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                size="icon-sm"
                                                aria-label={t("copyMetadata")}
                                                title={t("copyMetadata")}
                                                onClick={() => {
                                                    void navigator.clipboard
                                                        .writeText(
                                                            auditCopyLine(
                                                                item,
                                                                {
                                                                    time: t("colTime"),
                                                                    action: t("colAction"),
                                                                    actor: t("colActor"),
                                                                    target: t("colTarget"),
                                                                    details: t("colMetadata"),
                                                                },
                                                                t("systemActor"),
                                                            ),
                                                        )
                                                        .then(() =>
                                                            toast.add({
                                                                title: tCommon("copied"),
                                                                type: "success",
                                                                timeout: 2000,
                                                            }),
                                                        )
                                                        .catch(() => undefined);
                                                }}
                                            >
                                                <CopyIcon />
                                            </Button>
                                        </div>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>
            )}

            {query.hasNextPage ? (
                <div className="flex justify-center">
                    <Button
                        variant="outline"
                        disabled={query.isFetchingNextPage}
                        onClick={() => void query.fetchNextPage()}
                    >
                        {t("loadMore")}
                    </Button>
                </div>
            ) : null}

            <Dialog
                open={selected !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setSelected(null);
                    }
                }}
            >
                <DialogContent className="sm:max-w-xl">
                    <DialogHeader>
                        <DialogTitle>{t("colMetadata")}</DialogTitle>
                        <DialogDescription>{selected ? selected.action : null}</DialogDescription>
                    </DialogHeader>
                    {selected ? (
                        <div className="space-y-3 text-sm">
                            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                                <dt className="text-muted-foreground">{t("colTime")}</dt>
                                <dd>{formatDateTime(selected.created_at, locale)}</dd>
                                <dt className="text-muted-foreground">{t("colTarget")}</dt>
                                <dd>
                                    {targetLabel(selected) ? (
                                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs break-all">
                                            {targetLabel(selected)}
                                        </code>
                                    ) : (
                                        "—"
                                    )}
                                </dd>
                            </dl>
                            <pre className="max-h-96 overflow-auto rounded-lg border bg-muted p-3 text-xs">
                                {JSON.stringify(selected.details ?? {}, null, 2)}
                            </pre>
                        </div>
                    ) : null}
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setSelected(null)}
                        >
                            {tCommon("close")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
