import { useFlash } from "@/components/admin/flash";
import { useListFilters } from "@/components/admin/use-list-filters";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import type { ChannelDto } from "@/modules/projects/schemas";
import type { ProjectRepoConfigDto } from "@/modules/repositories/schemas";
import { SyncIcon } from "@primer/octicons-react";
import { Button, Select } from "@primer/react";
import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import styles from "./repositories.module.css";

export type RepoFormat = ProjectRepoConfigDto["format"];
type Tab = "overview" | "packages" | "snapshots";

export function useRepositoryNavigation(channels: ChannelDto[], format: RepoFormat) {
    const { params, changeFilters } = useListFilters();
    const pathname = usePathname();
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
        const filters = href(tab).slice(pathname.length);
        return `${pathname}/settings${filters}`;
    }

    function update(changes: Record<string, string>) {
        changeFilters(listQuery(tab, changes));
    }

    return { tab, channel, format, href, settingsHref, update, params };
}

export type RepositoryNavigation = ReturnType<typeof useRepositoryNavigation>;

export function useRepositoryList<T>(url: string) {
    const t = useTranslations("Repositories");
    const errors = useTranslations("ApiErrors");
    const [revision, setRevision] = useState(0);
    const [result, setResult] = useState<{
        url: string;
        revision: number;
        items: T[];
        error?: string;
    }>();

    useEffect(() => {
        if (!url) {
            return;
        }
        const controller = new AbortController();
        const { signal } = controller;
        apiFetch<{ items: T[] }>(url, { signal })
            .then(({ items }) => {
                if (!signal.aborted) {
                    setResult({ url, revision, items });
                }
            })
            .catch((error) => {
                if (!signal.aborted) {
                    setResult({
                        url,
                        revision,
                        items: [],
                        error: localizeApiError(error, errors, t("loadFailed")),
                    });
                }
            });
        return () => controller.abort();
    }, [url, revision, errors, t]);

    const current = result?.url === url ? result : undefined;
    return {
        items: current?.items ?? [],
        error: current?.error,
        loading: !!url && current?.revision !== revision,
        refresh: () => setRevision((value) => value + 1),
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

export function ChannelFilter({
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
