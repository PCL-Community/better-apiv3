"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { ProjectCreateDialog } from "@/components/admin/project-create-dialog";
import { formatDateTime } from "@/lib/format";
import type { ProjectDto } from "@/modules/projects/schemas";
import { SearchIcon } from "@primer/octicons-react";
import { Label, Link, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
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
            header: "项目",
            rowHeader: true,
            renderCell: (project) => (
                <Link href={`/admin/organizations/${organizationId}/projects/${project.id}`}>
                    {project.name}
                </Link>
            ),
        },
        {
            id: "slug",
            header: "slug",
            renderCell: (project) => <code style={{ fontSize: 12 }}>{project.slug}</code>,
        },
        {
            id: "languages",
            header: "语言",
            renderCell: (project) => (
                <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
          <Label variant="secondary">{project.defaultLocale}</Label>
          <span style={{ color: "var(--fgColor-muted)", fontSize: 12 }}>
            {project.supportedLocales.length} 种
          </span>
        </span>
            ),
        },
        {
            id: "updatedAt",
            header: "更新时间",
            renderCell: (project) => (
                <span style={{ color: "var(--fgColor-muted)", fontSize: 12 }}>
          {formatDateTime(project.updatedAt)}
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
                                aria-label="搜索项目"
                                leadingVisual={SearchIcon}
                                placeholder="搜索项目名称或 slug"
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
                ariaLabel="项目列表"
                data={filtered}
                columns={columns}
                emptyTitle={projects.length === 0
                    ? "还没有项目"
                    : "没有匹配的项目"}
                emptyDescription={
                    projects.length === 0
                        ? "创建第一个项目后，再配置目标、频道和公告。"
                        : "调整搜索关键词。"
                }
            />
        </div>
    );
}
