import { Label, Link } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { AdminDataTable } from "@/components/admin-data-table";
import { FilterBar } from "@/components/filter-bar";
import ConsoleLink from "@/components/router-link";
import { DirectoryResults } from "@/features/organizations/directory-results";
import { organizationProjects } from "@/features/organizations/queries";
import { formatDateTime } from "@/lib/format";

export function ProjectTable({ organizationId }: { organizationId: string }) {
    const t = useTranslations("Projects");
    const locale = useLocale();
    const [query, setQuery] = useState("");
    const result = useInfiniteQuery({
        ...organizationProjects(organizationId, query),
        placeholderData: keepPreviousData,
    });
    const projects = result.data?.pages.flatMap((page) => page.items) ?? [];
    const showSearch =
        projects.length > 8
        || !!query
        || result.isPlaceholderData
        || result.isError;
    const columns: Column<(typeof projects)[number]>[] = [
        {
            id: "name",
            header: t("colProject"),
            rowHeader: true,
            renderCell: (project) => (
                <Link
                    as={ConsoleLink}
                    href={`/admin/organizations/${organizationId}/projects/${project.id}`}
                    className="project-table-name"
                >
                    {project.name}
                </Link>
            ),
        },
        {
            id: "slug",
            header: t("colSlug"),
            renderCell: (project) => (
                <code className="gh-code project-table-slug">{project.slug}</code>
            ),
        },
        {
            id: "languages",
            header: t("colLanguages"),
            renderCell: (project) => (
                <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                    <Label variant="secondary">{project.defaultLocale}</Label>
                    <span style={{ color: "var(--fgColor-muted)", fontSize: 12 }}>
                        {t("localeCountShort", { count: project.localeCount })}
                    </span>
                </span>
            ),
        },
        {
            id: "updatedAt",
            header: t("colUpdatedAt"),
            renderCell: (project) => (
                <span style={{ color: "var(--fgColor-muted)", fontSize: 12 }}>
                    {formatDateTime(project.updatedAt, locale)}
                </span>
            ),
        },
    ];

    return (
        <div style={{ display: "grid", gap: 16 }}>
            {showSearch && (
                <FilterBar
                    label={t("searchAriaLabel")}
                    placeholder={t("searchPlaceholder")}
                    fields={[{ key: "q", label: t("searchAriaLabel") }]}
                    values={{ q: query }}
                    textKey="q"
                    onSearch={({ q }) => setQuery(q)}
                />
            )}
            <DirectoryResults result={result}>
                <AdminDataTable
                    ariaLabel={t("listAriaLabel")}
                    data={projects}
                    columns={columns}
                    emptyTitle={query.trim() ? t("emptyFilteredTitle") : t("emptyTitle")}
                    emptyDescription={query.trim() ? t("emptyFilteredDesc") : t("emptyDesc")}
                />
            </DirectoryResults>
        </div>
    );
}
