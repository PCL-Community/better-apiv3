import type { ReactNode } from "react";

import { ProjectMobileNav, ProjectSidebar } from "./project-sidebar";

export function ProjectFrame({
    organizationId,
    projectId,
    children,
}: {
    organizationId: string;
    projectId: string;
    children: ReactNode;
}) {
    return (
        <div className="project-shell">
            <aside className="project-sidebar">
                <ProjectSidebar
                    organizationId={organizationId}
                    projectId={projectId}
                />
            </aside>
            <div className="project-main">
                <ProjectMobileNav
                    organizationId={organizationId}
                    projectId={projectId}
                />
                {children}
            </div>
        </div>
    );
}
