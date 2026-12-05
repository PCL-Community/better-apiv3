"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { ProjectCreateDialog } from "@/components/admin/project-create-dialog";
import { formatDateTime } from "@/lib/format";
import type { ProjectDto } from "@/modules/projects/schemas";
import { SearchIcon } from "@primer/octicons-react";
import { Label, Link, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";

export function ProjectTable(
    {
        organizationId,
        projects,
        canManage,
    }: {
        organizationId: string;
        projects: ProjectDto[];
        canManage: boolean;
    },
) {
    const t = useTranslations("Projects");
    const locale = useLocale();
    const [query, setQuery] = useState("");
    const filtered = query.trim()
        ? projects.filter((project) => {
            const value = query.trim().toLowerCase();
            return (
                project.name.toLowerCase().includes(value) ||
                project.slug.toLowerCase().includes(value)
            );
        })
        : projects;

    const columns: Column<ProjectDto>[] = [
        {
            id: "name",
            header: t("colProject"),
            rowHeader: true,
            renderCell: (project) => (
                <Link href={`/admin/organizations/${organizationId}/projects/${project.id}`}>
                    {project.name}
                </Link>
            ),
        },
        {
            id: "slug",
            header: t("colSlug"),
            renderCell: (project) => <code className="gh-code">{project.slug}</code>,
        },
        {
            id: "languages",
            header: t("colLanguages"),
            renderCell: (project) => (
                <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
          <Label variant="secondary">{project.defaultLocale}</Label>
          <span style={{ color: "var(--fgColor-muted)", fontSize: 12 }}>
            {t("localeCountShort", { count: project.supportedLocales.length })}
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
                    projects.length > 8
                        ? (
                            <TextInput
                                className="filter-bar-search"
                                aria-label={t("searchAriaLabel")}
                                leadingVisual={SearchIcon}
                                placeholder={t("searchPlaceholder")}
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                            />
                        )
                        : null
                }
                action={
                    canManage
                        ? (
                            <ProjectCreateDialog organizationId={organizationId} canManage={canManage}/>
                        )
                        : null
                }
            />
            <AdminDataTable
                ariaLabel={t("listAriaLabel")}
                data={filtered}
                columns={columns}
                emptyTitle={projects.length === 0
                    ? t("emptyTitle")
                    : t("emptyFilteredTitle")}
                emptyDescription={
                    projects.length === 0
                        ? t("emptyDesc")
                        : t("emptyFilteredDesc")
                }
            />
        </div>
    );
}
