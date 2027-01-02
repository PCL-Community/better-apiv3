import { EyeIcon } from "@primer/octicons-react";
import { Banner, Button, Dialog, IconButton, Label, Stack, Text } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import type { ResultOf } from "@/api/contract";
import { AdminDataTable } from "@/components/admin-data-table";
import { localizeApiError } from "@/i18n/errors";
import { formatDateTime } from "@/lib/format";

import { auditTrail } from "./audit";
import { auditActions, auditTargetTypes, parseAuditSearch } from "./audit-search";
import { FilterBar } from "@/components/filter-bar";
import styles from "./member-search.module.css";

type AuditLogItem = Omit<ResultOf<"auditLog">["items"][number], "id"> & { id: string };

export function AuditLogViewer({ organizationId }: { organizationId: string }) {
    const t = useTranslations("Audit");
    const search = useTranslations("AuditSearch");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const [query, setQuery] = useState("");
    const [applied, setApplied] = useState({ action: "", targetType: "" });
    const [detail, setDetail] = useState<AuditLogItem | null>(null);
    const returnFocus = useRef<HTMLButtonElement | null>(null);

    const logs = useInfiniteQuery({
        ...auditTrail(organizationId, applied),
        refetchOnMount: false,
        placeholderData: keepPreviousData,
    });
    const items =
        logs.data?.pages.flatMap((page) =>
            page.items.map((item) => ({ ...item, id: String(item.id) })),
        ) ?? [];
    const loading = logs.isFetching;
    const error = logs.error ? localizeApiError(logs.error, tApiErrors, t("loadFailed")) : null;
    const columns: Array<Column<AuditLogItem>> = [
        {
            id: "createdAt",
            header: t("colTime"),
            field: "created_at",
            renderCell: (row) => (
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)", whiteSpace: "nowrap" }}
                >
                    {formatDateTime(row.created_at, locale)}
                </Text>
            ),
        },
        {
            id: "action",
            header: t("colAction"),
            field: "action",
            rowHeader: true,
            renderCell: (row) => <Label variant="accent">{row.action}</Label>,
        },
        {
            id: "actorUserId",
            header: t("colActor"),
            field: "actor_id",
            renderCell: (row) => (
                <Text size="small">{row.actor_name ?? row.actor_id ?? t("systemActor")}</Text>
            ),
        },
        {
            id: "targetType",
            header: t("colTarget"),
            field: "target_type",
            renderCell: (row) => {
                const target = [row.target_type, row.target_id].filter(Boolean).join(":");
                return target ? (
                    <code className="gh-code audit-value">{target}</code>
                ) : (
                    <Text
                        size="small"
                        style={{ color: "var(--fgColor-muted)" }}
                    >
                        —
                    </Text>
                );
            },
        },
        {
            id: "details",
            header: "",
            renderCell: (row) => (
                <div className={styles.memberActions}>
                    <IconButton
                        icon={EyeIcon}
                        variant="invisible"
                        size="small"
                        aria-label={t("showMetadata")}
                        onClick={(event) => {
                            returnFocus.current = event.currentTarget;
                            setDetail(row);
                        }}
                    />
                </div>
            ),
        },
    ];

    return (
        <Stack
            direction="vertical"
            gap="normal"
        >
            {error && (
                <Banner
                    title={t("queryFailedTitle")}
                    description={error}
                    variant="critical"
                />
            )}
            <FilterBar
                fields={[
                    {
                        key: "action",
                        label: search("actionField"),
                        options: auditActions.map((value) => ({ value })),
                        allowCustomValue: true,
                    },
                    {
                        key: "target",
                        label: search("targetField"),
                        options: auditTargetTypes.map((value) => ({
                            value,
                            label: search(`targetTypes.${value}`),
                        })),
                        allowCustomValue: true,
                    },
                ]}
                label={search("label")}
                placeholder={search("placeholder")}
                validate={(value) => {
                    const { issue } = parseAuditSearch(value);
                    return issue ? search(`errors.${issue}`) : undefined;
                }}
                value={query}
                onChange={setQuery}
                onSearch={() => setApplied(parseAuditSearch(query).filters)}
            />
            <AdminDataTable
                cardBreakpoint={1024}
                ariaLabel={t("listAriaLabel")}
                data={items}
                columns={columns}
                getRowId={(row) => row.id}
                emptyTitle={t("emptyTitle")}
                emptyDescription={t("emptyDesc")}
            />
            {logs.hasNextPage && (
                <div>
                    <Button
                        variant="default"
                        disabled={loading}
                        loading={loading}
                        onClick={() => void logs.fetchNextPage({ cancelRefetch: false })}
                    >
                        {loading ? tCommon("loading") : t("loadMore")}
                    </Button>
                </div>
            )}
            {detail && (
                <Dialog
                    title={t("detailTitle")}
                    width="large"
                    onClose={() => setDetail(null)}
                    returnFocusRef={returnFocus}
                    footerButtons={[{ content: tCommon("close"), onClick: () => setDetail(null) }]}
                >
                    <dl className={styles.auditDetails}>
                        <dt>{t("colTime")}</dt>
                        <dd>{formatDateTime(detail.created_at, locale)}</dd>
                        <dt>{t("colAction")}</dt>
                        <dd>{detail.action}</dd>
                        <dt>{t("colActor")}</dt>
                        <dd>{detail.actor_name ?? detail.actor_id ?? t("systemActor")}</dd>
                        <dt>{t("colTarget")}</dt>
                        <dd>
                            {[detail.target_type, detail.target_id].filter(Boolean).join(":")
                                || "—"}
                        </dd>
                    </dl>
                    <Text
                        as="h3"
                        size="medium"
                        weight="semibold"
                    >
                        {t("colMetadata")}
                    </Text>
                    <pre className={styles.auditJson}>
                        {JSON.stringify(detail.details, null, 2)}
                    </pre>
                </Dialog>
            )}
        </Stack>
    );
}
