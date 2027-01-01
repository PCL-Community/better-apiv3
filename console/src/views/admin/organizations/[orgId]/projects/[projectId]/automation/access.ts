import type { Read } from "@/client/queries";
import type { OrgRole } from "@/modules/access/roles";
import { publicationChannels, type releasePlans } from "@/client/releases";
import type { ProjectDto } from "@/client/types";

export async function publicationAccess(
    read: Read,
    userId: string,
    project: ProjectDto,
    role: OrgRole,
) {
    if (role !== "owner" && role !== "maintainer") {
        return null;
    }
    const scope = { orgId: project.organizationId, projectId: project.id, project: project.slug };
    return {
        scope,
        owner: role === "owner",
        deviceId: `${userId}:${scope.orgId}:${scope.projectId}`,
        channels: await publicationChannels(read, project.id),
    };
}

export type PublicationAccess = Awaited<ReturnType<typeof publicationAccess>>;

export function visiblePlans(
    access: PublicationAccess,
    plans: Awaited<ReturnType<typeof releasePlans>>,
) {
    return access
        ? plans
        : plans.map((plan) => ({
              ...plan,
              repository: "",
              commit: plan.versionCommit ?? "",
              runId: null,
              pastRuns: [],
              followUps: [],
              followUpAt: null,
              error: null,
              retryable: false,
          }));
}
