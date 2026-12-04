"use client";

import { Breadcrumbs } from "@primer/react";

export type BreadcrumbItem = {
    label: string;
    href?: string;
};

export function PageBreadcrumbs({ items }: { items: BreadcrumbItem[] }) {
    return (
        <Breadcrumbs overflow="wrap">
            {items.map((item, index) => (
                <Breadcrumbs.Item
                    key={`${item.label}-${index}`}
                    {...(
                        item.href
                            ? { href: item.href }
                            : {}
                    )}
                >
                    {item.label}
                </Breadcrumbs.Item>
            ))}
        </Breadcrumbs>
    );
}
