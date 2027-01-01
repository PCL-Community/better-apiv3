import { useLocation, useSearch } from "@tanstack/react-router";

import { PageTabs } from "@/components/page-tabs";

export function SparkleTabs({
    label,
    tabs,
    tab,
    defaultChannel,
}: {
    label: string;
    tabs: { id: string; label: string }[];
    tab: string;
    defaultChannel: string;
}) {
    const path = useLocation({ select: (location) => location.pathname });
    const search = useSearch({
        from: "/admin/_shell/organizations/$orgId/projects/$projectId/sparkle",
    });
    const channel = search.channel ?? (tab === "overview" ? defaultChannel : "");
    return (
        <PageTabs
            label={label}
            items={tabs.map(({ id, label }) => {
                const params = new URLSearchParams({ tab: id });
                if (channel && (id === "publications" || id === "overview")) {
                    params.set("channel", channel);
                }
                return { id, label, href: `${path}?${params}`, active: tab === id };
            })}
        />
    );
}
