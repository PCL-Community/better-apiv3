import { SearchIcon } from "@primer/octicons-react";
import { Label, Link, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { AdminDataTable } from "@/components/admin-data-table";
import { ListToolbar } from "@/components/list-toolbar";
import ConsoleLink from "@/components/router-link";
import { formatDateTime } from "@/lib/format";

import { ProjectCreateDialog } from "./project-create-dialog";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useListSearch } from "@/components/use-list-search";
import { DirectoryResults } from "@/features/organizations/directory-results";
import { organizationProjects } from "@/features/organizations/queries";

export function ProjectTable({
    organizationId,
    canManage,
}: {
    organizationId: string;
    canManage: boolean;
}) {
    const t = useTranslations("Projects");
    const locale = useLocale();
    const [query, setQuery] = useState("");
    const input = useListSearch(query, setQuery);
    const result = useInfiniteQuery({
        ...organizationProjects(organizationId, query),
        placeholderData: keepPreviousData,
    });
    const projects = result.data?.pages.flatMap((page) => page.items) ?? [];
    const showSearch =
        projects.length > 8
        || !!input.value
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
            <ListToolbar
                filters={
                    showSearch ? (
                        <TextInput
                            className="filter-bar-search"
                            aria-label={t("searchAriaLabel")}
                            leadingVisual={SearchIcon}
                            placeholder={t("searchPlaceholder")}
                            {...input}
                        />
                    ) : null
                }
                action={
                    canManage ? (
                        <ProjectCreateDialog
                            organizationId={organizationId}
                            canManage={canManage}
                        />
                    ) : null
                }
            />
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
