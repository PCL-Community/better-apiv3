import { useSuspenseQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { notFound } from "@/app/navigation";
import { projectTargets, type ProjectDto, type ProjectScope } from "@/features/projects/queries";
import type { OrganizationDto } from "@/features/security/accounts";
import { AdminPage } from "@/layouts/admin-page";

import { publicationAccess } from "./access";
import { releaseFilters, type ReleaseQuery } from "./filters";
import type { Draft } from "./model";
import { PublishForm } from "./publish-form";
import { buildProfile, channelSettings, releaseOptions } from "./settings";

export default function NewReleasePage({
    title,
    scope,
    project,
    organization,
    userId,
    draft,
    query,
}: {
    title: string;
    scope: ProjectScope;
    project: ProjectDto;
    organization: OrganizationDto;
    userId: string;
    draft?: Draft;
    query: ReleaseQuery;
}) {
    const { data: settings } = useSuspenseQuery(releaseOptions(scope));
    const {
        data: { targets },
    } = useSuspenseQuery(projectTargets(scope));
    const draftId = useMemo(() => draft?.id ?? crypto.randomUUID(), [draft?.id]);
    const access = publicationAccess(settings, userId, project, organization.role);
    if (!access) {
        notFound();
    }

    const profile = buildProfile(settings);
    const channels = channelSettings(settings, project.id);
    const filters = releaseFilters({ ...query, channel: query.filterChannel });

    return (
        <AdminPage title={title}>
            <PublishForm
                key={draftId}
                draftId={draftId}
                draft={draft}
                locales={project.supportedLocales}
                defaultLocale={project.defaultLocale}
                access={access}
                channels={channels.filter(
                    (item) =>
                        item.channelId === draft?.channelId
                        || !profile
                        || !Object.keys(profile.channels).length
                        || (Object.hasOwn(profile.channels, item.channel)
                            && profile.channels[item.channel] !== "nightly"),
                )}
                targets={targets.filter((target) => target.delivery === "direct")}
                filters={filters}
                initialChannel={Array.isArray(query.channel) ? "" : query.channel}
            />
        </AdminPage>
    );
}
