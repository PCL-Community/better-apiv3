import { useIsMutating, useQuery, useSuspenseQuery } from "@tanstack/react-query";

import { useEffect, useRef } from "react";

import { invalidateProject, projectKey, queryClient } from "@/app/query-client";
import { hasRequiredRole } from "@/features/organizations/roles";
import type { ProjectDto, ProjectScope } from "@/features/projects/queries";
import type { OrganizationDto } from "@/features/security/accounts";
import { AdminPage } from "@/layouts/admin-page";

import { publicationAccess } from "./access";
import {
    AutomatedRelease,
    ReleaseActions,
    ReleaseMetadata,
    ReleaseTitle,
} from "./automated-release";
import { publicationFiles, releaseDetail } from "./detail";
import { releaseOptions } from "./settings";

export default function ReleasePage({
    scope,
    project,
    organization,
    userId,
    publicBase,
}: {
    scope: ProjectScope & { releaseId: string };
    project: ProjectDto;
    organization: OrganizationDto;
    userId: string;
    publicBase: string | null;
}) {
    const pending = useIsMutating({ mutationKey: [...projectKey(scope), "plans"] });
    const options = releaseDetail(scope, scope.releaseId);
    const {
        data: { plan, assets, notes, jobs, history },
    } = useSuspenseQuery({
        ...options,
        refetchInterval: pending ? false : options.refetchInterval,
    });
    const { data } = useQuery({
        ...releaseOptions(scope),
        enabled: hasRequiredRole(organization.role, "maintainer"),
        refetchInterval: ({ state: { data } }) =>
            !pending
            && !plan.recovery
            && plan.state === "failed"
            && plan.retryable
            && data?.channels.some((c) => c.id === plan.channelId && c.busy)
                ? 10_000
                : false,
    });
    const state = plan.recovery ? "uncertain" : plan.state;
    const previous = useRef(state);

    useEffect(() => {
        if (previous.current === state) {
            return;
        }
        const before = previous.current;
        previous.current = state;
        const terminal = ["published", "failed", "cancelled"];
        if (pending || (!terminal.includes(before) && !terminal.includes(state))) {
            return;
        }

        void invalidateProject(scope, "overview", "release-settings", "channels");
        void queryClient.invalidateQueries({ queryKey: [...projectKey(scope), "plans", "list"] });
    }, [state, scope, pending]);
    const access = publicationAccess(data, userId, project, organization.role);
    const files = publicationFiles(assets, organization.slug, project.slug);

    return (
        <AdminPage
            title={<ReleaseTitle plan={plan} />}
            description={
                <ReleaseMetadata
                    plan={plan}
                    project={project}
                />
            }
            actions={
                plan.state !== "failed" && (
                    <ReleaseActions
                        plan={plan}
                        access={access}
                    />
                )
            }
        >
            <AutomatedRelease
                plan={plan}
                access={access}
                files={files}
                jobs={jobs}
                history={history}
                notes={notes}
                baseUrl={publicBase || location.origin}
                defaultLocale={project.defaultLocale}
            />
        </AdminPage>
    );
}
