import type { OrgRole } from "@/modules/access/roles";
import { publicationChannels, type releasePlans } from "@/modules/automation/service";
import type { ProjectDto } from "@/modules/projects/schemas";

export async function publicationAccess(userId: string, project: ProjectDto, role: OrgRole) {
    if (role !== "owner" && role !== "maintainer") {
        return null;
    }
    const scope = { orgId: project.organizationId, projectId: project.id, project: project.slug };
    return {
        scope,
        owner: role === "owner",
        deviceId: `${userId}:${scope.orgId}:${scope.projectId}`,
        channels: await publicationChannels(project.id),
    };
}

export type PublicationAccess = Awaited<ReturnType<typeof publicationAccess>>;

export function visiblePlans(
    access: PublicationAccess,
    plans: Awaited<ReturnType<typeof releasePlans>>,
) {
    return access
        ? plans
        : plans.map((plan) => (
            {
                ...plan,
                repository: "",
                commit: plan.versionCommit ?? "",
                runId: null,
                pastRuns: [],
                followUps: [],
                followUpAt: null,
                error: null,
                retryable: false,
            }
        ));
}
