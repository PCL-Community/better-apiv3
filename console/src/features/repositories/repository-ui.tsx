import { SyncIcon } from "@primer/octicons-react";
import { Button, Select } from "@primer/react";
import type { UseQueryResult } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useFlash } from "@/components/flash";
import { useCursorRecovery } from "@/app/use-cursor-recovery";
import { useListFilters } from "@/components/use-list-filters";
import type { ProjectRepoConfigDto } from "@/features/distribution/queries";
import type { ChannelDto } from "@/features/projects/queries";
import { localizeApiError } from "@/i18n/errors";

import styles from "./repositories.module.css";

export type RepoFormat = ProjectRepoConfigDto["format"];
type Tab = "overview" | "packages" | "snapshots";

export function useRepositoryNavigation(channels: ChannelDto[], format: RepoFormat) {
    const { params, changeFilters } = useListFilters();
    const pathname = useLocation({ select: (location) => location.pathname });
    const current = params.get("tab");
    const tab: Tab = current === "packages" || current === "snapshots" ? current : "overview";
    const selected = params.get("channel");
    const channel = channels.find((item) => item.id === selected);

    function listQuery(next: Tab, changes: Record<string, string> = {}) {
        const query = new URLSearchParams();
        if (next !== "overview") {
            query.set("tab", next);
            const filter = next === "packages" ? "q" : "state";
            const value = params.get(filter);
            if (next === tab && value) {
                query.set(filter, value);
            }
        }
        if (channel) {
            query.set("channel", channel.id);
        }
        for (const [name, value] of Object.entries(changes)) {
            if (value) {
                query.set(name, value);
            } else {
                query.delete(name);
            }
        }
        return query;
    }

    function href(next: Tab, changes?: Record<string, string>) {
        const query = listQuery(next, changes);
        return query.size ? `${pathname}?${query.toString()}` : pathname;
    }

    function settingsHref() {
        const filters = href(tab, { cursor: params.get("cursor") ?? "" }).slice(pathname.length);
        return `${pathname}/settings${filters}`;
    }

    function update(changes: Record<string, string>) {
        changeFilters(listQuery(tab, changes));
    }

    return { tab, channel, format, href, settingsHref, update, params };
}

export type RepositoryNavigation = ReturnType<typeof useRepositoryNavigation>;

export function useRepositoryResult<T extends { items: unknown[] }>(result: UseQueryResult<T>) {
    const t = useTranslations("Repositories");
    const errors = useTranslations("ApiErrors");

    const recovering = useCursorRecovery({ error: result.error });

    return {
        items: result.isError ? [] : ((result.data?.items ?? []) as T["items"]),
        error:
            result.error && !recovering
                ? localizeApiError(result.error, errors, t("loadFailed"))
                : undefined,
        loading: result.isFetching,
        refresh: () => void result.refetch(),
    };
}

export function useRepositoryAction() {
    const errors = useTranslations("ApiErrors");
    const { showFlash } = useFlash();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");

    async function run(action: () => Promise<void>, success: string, failure: string) {
        if (pending) {
            return;
        }
        setError("");
        setPending(true);
        try {
            await action();
            showFlash(success, "success");
        } catch (cause) {
            setError(localizeApiError(cause, errors, failure));
        } finally {
            setPending(false);
        }
    }

    return { pending, error, run };
}

export function RefreshButton({ loading, refresh }: { loading: boolean; refresh: () => void }) {
    const t = useTranslations("Repositories");
    return (
        <Button
            leadingVisual={SyncIcon}
            disabled={loading}
            loading={loading}
            onClick={refresh}
        >
            {t("refresh")}
        </Button>
    );
}

export function ChannelSelect({
    channels,
    selected,
    onSelect,
    allowAll,
    compact,
    allLabel,
}: {
    compact?: boolean;
    channels: ChannelDto[];
    selected: string;
    onSelect: (id: string) => void;
    allowAll?: boolean;
    allLabel?: string;
}) {
    const t = useTranslations("Repositories");
    return (
        <Select
            size={compact ? "small" : "medium"}
            className={styles.select}
            aria-label={t("channelLabel")}
            value={selected}
            onChange={(e) => onSelect(e.target.value)}
        >
            {allowAll && <Select.Option value="">{allLabel ?? t("allChannels")}</Select.Option>}
            {channels.map((channel) => (
                <Select.Option
                    key={channel.id}
                    value={channel.id}
                >
                    {channel.name} ({channel.slug})
                </Select.Option>
            ))}
        </Select>
    );
}
