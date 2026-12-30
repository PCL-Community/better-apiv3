"use client";

import { PageTabs } from "@/components/admin/page-tabs";
import { usePathname, useSearchParams } from "next/navigation";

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
    const path = usePathname();
    const search = useSearchParams();
    const channel = search.get("channel") ?? (tab === "overview" ? defaultChannel : "");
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
