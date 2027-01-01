import { PagePath, usePathname } from "@/client/navigation";
import { type BreadcrumbItem, PageBreadcrumbs } from "@/components/page-breadcrumbs";
import { PageHeader } from "@primer/react";
import React, { useContext } from "react";

function Header({
    breadcrumbs,
    title,
    description,
    actions,
}: {
    breadcrumbs: BreadcrumbItem[];
    title: React.ReactNode;
    description?: React.ReactNode;
    actions?: React.ReactNode;
}) {
    const parents = breadcrumbs.slice(0, -1);

    return (
        <div className="admin-page-header">
            <PageHeader>
                {parents.length > 0 ? (
                    <PageHeader.ContextArea hidden={false}>
                        <PageBreadcrumbs items={parents} />
                    </PageHeader.ContextArea>
                ) : null}
                <PageHeader.TitleArea>
                    <PageHeader.Title as="h1">{title}</PageHeader.Title>
                </PageHeader.TitleArea>
                {description ? (
                    <PageHeader.Description>{description}</PageHeader.Description>
                ) : null}
                {actions ? <PageHeader.Actions>{actions}</PageHeader.Actions> : null}
            </PageHeader>
        </div>
    );
}

export function AdminPage({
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
}) {
    const pathname = useContext(PagePath);
    const navigating = usePathname() !== pathname;

    return (
        <div
            key={pathname}
            className="admin-page-stack"
            inert={navigating}
        >
            <Header
                breadcrumbs={breadcrumbs}
                title={title}
                {...(description ? { description } : {})}
                {...(actions ? { actions } : {})}
            />
            {children}
        </div>
    );
}
