"use client";

import { type BreadcrumbItem, PageBreadcrumbs } from "@/components/page-breadcrumbs";
import { ProjectMobileNav, ProjectSidebar } from "@/components/project-sidebar";
import { PageHeader } from "@primer/react";
import React from "react";

function Header(
    {
        breadcrumbs,
        title,
        description,
        actions,
    }: {
        breadcrumbs: BreadcrumbItem[];
        title: React.ReactNode;
        description?: React.ReactNode;
        actions?: React.ReactNode;
    },
) {
    const parents = breadcrumbs.slice(0, -1);

    return (
        <div className="admin-page-header">
            <PageHeader>
                {parents.length > 0
                    ? (
                        <PageHeader.ContextArea hidden={false}>
                            <PageBreadcrumbs items={parents}/>
                        </PageHeader.ContextArea>
                    )
                    : null}
                <PageHeader.TitleArea>
                    <PageHeader.Title as="h1">{title}</PageHeader.Title>
                </PageHeader.TitleArea>
                {description
                    ? <PageHeader.Description>{description}</PageHeader.Description>
                    : null}
                {actions
                    ? <PageHeader.Actions>{actions}</PageHeader.Actions>
                    : null}
            </PageHeader>
        </div>
    );
}

export function AdminPage(
    {
        breadcrumbs,
        title,
        description,
        actions,
        children,
    }: {
        breadcrumbs: BreadcrumbItem[];
        title: React.ReactNode;
        description?: React.ReactNode;
        actions?: React.ReactNode;
        children: React.ReactNode;
    },
) {
    return (
        <div className="admin-page-stack">
            <Header
                breadcrumbs={breadcrumbs}
                title={title}
                {...(
                    description
                        ? { description }
                        : {}
                )}
                {...(
                    actions
                        ? { actions }
                        : {}
                )}
            />
            {children}
        </div>
    );
}

export function ProjectPage(
    {
        organizationId,
        projectId,
        breadcrumbs,
        title,
        description,
        actions,
        children,
    }: {
        organizationId: string;
        projectId: string;
        breadcrumbs: BreadcrumbItem[];
        title: React.ReactNode;
        description?: React.ReactNode;
        actions?: React.ReactNode;
        children: React.ReactNode;
    },
) {
    return (
        <div className="project-shell">
            <aside className="project-sidebar">
                <ProjectSidebar organizationId={organizationId} projectId={projectId}/>
            </aside>
            <div className="project-main">
                <ProjectMobileNav organizationId={organizationId} projectId={projectId}/>
                <div className="admin-page-stack">
                    <Header
                        breadcrumbs={breadcrumbs}
                        title={title}
                        {...(
                            description
                                ? { description }
                                : {}
                        )}
                        {...(
                            actions
                                ? { actions }
                                : {}
                        )}
                    />
                    {children}
                </div>
            </div>
        </div>
    );
}
