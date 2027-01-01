import { PageHeader } from "@primer/react";
import { useRouterState } from "@tanstack/react-router";
import React from "react";

import { PageBreadcrumbs, useBreadcrumbs } from "./page-breadcrumbs";

function Header({
    title,
    description,
    actions,
}: {
    title: React.ReactNode;
    description?: React.ReactNode;
    actions?: React.ReactNode;
}) {
    const parents = useBreadcrumbs();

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
    title,
    description,
    actions,
    children,
}: {
    title: React.ReactNode;
    description?: React.ReactNode;
    actions?: React.ReactNode;
    children: React.ReactNode;
}) {
    const pathname = useRouterState({
        select: (state) => state.resolvedLocation?.pathname ?? state.location.pathname,
    });
    const navigating = useRouterState({ select: (state) => state.location.pathname !== pathname });

    return (
        <div
            key={pathname}
            className="admin-page-stack"
            inert={navigating}
        >
            <Header
                title={title}
                {...(description ? { description } : {})}
                {...(actions ? { actions } : {})}
            />
            {children}
        </div>
    );
}
