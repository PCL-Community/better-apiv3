import { ProjectPage } from "@/components/admin-page";

import { requireAccount, getOrganizationRole, getOrganization } from "@/client/accounts";
import { draftsFor, getBuildProfile, channelSettings } from "@/client/releases";
import { getOrganizationProject, listProjectTargets } from "@/client/projects";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

import { publicationAccess } from "../../automation/access";
import { PublishForm } from "./publish-form";
import { filterSuffix, releaseFilters, type ReleaseQuery } from "./release-filters";

async function releaseTitle(query: ReleaseQuery) {
    return query.draft
        ? (await getTranslations("ReleaseFlow"))("draftView")
        : (await getTranslations("Automation"))("publishAction");
}

export async function generateMetadata({ searchParams }: { searchParams: Promise<ReleaseQuery> }) {
    return { title: await releaseTitle(await searchParams) };
}

export default async function NewReleasePage({
    params,
    searchParams,
}: {
    params: Promise<{ orgId: string; projectId: string }>;
    searchParams: Promise<ReleaseQuery>;
}) {
    const { orgId, projectId } = await params;
    const session = await requireAccount();
    const userId = session.user.id;
    const role = await getOrganizationRole(orgId);

    if (role !== "owner" && role !== "maintainer") {
        notFound();
    }

    const [org, project, targets, orgs, projects, nav, query] = await Promise.all([
        getOrganization(orgId),
        getOrganizationProject(orgId, projectId),
        listProjectTargets(orgId, projectId),
        getTranslations("Orgs"),
        getTranslations("Projects"),
        getTranslations("Nav"),
        searchParams,
    ]);

    const [access, channels, profile] = await Promise.all([
        publicationAccess(userId, project, role),
        channelSettings(project.id),
        getBuildProfile(project.id),
    ]);
    if (!access) {
        notFound();
    }

    if (
        query.draft !== undefined
        && (typeof query.draft !== "string"
            || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(query.draft))
    ) {
        notFound();
    }

    const [draft] = typeof query.draft === "string" ? await draftsFor(projectId, query.draft) : [];
    if (query.draft && !draft) {
        notFound();
    }
    const title = await releaseTitle(query);
    const base = `/admin/organizations/${orgId}`;
    const path = `${base}/projects/${project.id}`;
    const filters = releaseFilters({ ...query, channel: query.filterChannel });

    return (
        <ProjectPage
            organizationId={orgId}
            projectId={project.id}
            title={title}
            breadcrumbs={[
                { label: orgs("title"), href: "/admin" },
                { label: org.name, href: base },
                { label: projects("title"), href: `${base}/projects` },
                { label: project.name, href: path },
                { label: nav("releases"), href: `${path}/releases${filterSuffix(filters)}` },
                { label: title },
            ]}
        >
            <PublishForm
                key={draft?.id}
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
        </ProjectPage>
    );
}
