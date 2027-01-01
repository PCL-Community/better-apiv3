import type { OrgRole } from "@/features/organizations/roles";
import type { ProjectDto } from "@/features/projects/queries";

import type { Settings } from "./model";
import { publicationChannels } from "./settings";

export function publicationAccess(
    settings: Settings | undefined,
    userId: string,
    project: ProjectDto,
    role: OrgRole,
) {
    if (!settings || (role !== "owner" && role !== "maintainer")) {
        return null;
    }
    const scope = { orgId: project.organizationId, projectId: project.id, project: project.slug };
    return {
        scope,
        owner: role === "owner",
        deviceId: `${userId}:${scope.orgId}:${scope.projectId}`,
        channels: publicationChannels(settings),
    };
}

export type PublicationAccess = ReturnType<typeof publicationAccess>;
