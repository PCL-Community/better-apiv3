import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { getOrganizationRole } from "@/modules/access/service";
import { draftsFor } from "@/modules/automation/drafts";
import { getBuildProfile } from "@/modules/automation/profile";
import { channelSettings } from "@/modules/automation/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject, listProjectTargets } from "@/modules/projects/service";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { z } from "zod";
import { publicationAccess } from "../../automation/access";
import { PublishForm } from "./publish-form";
import { filterSuffix, releaseFilters, type ReleaseQuery } from "./release-filters";

async function releaseTitle(query: ReleaseQuery) {
    return query.draft
        ? (
            await getTranslations("ReleaseFlow")
        )("draftView")
        : (
            await getTranslations("Automation")
        )("publishAction");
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
    const session = await requireServerSession();
    const userId = session.user.id;
    const role = await getOrganizationRole(userId, orgId);
    if (role !== "owner" && role !== "maintainer") {
        notFound();
    }
    const [org, project, targets, orgs, projects, nav, query] = await Promise.all([
        getOrganization(userId, orgId),
        getOrganizationProject(userId, orgId, projectId),
        listProjectTargets(userId, orgId, projectId),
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
    if (query.draft !== undefined && !z.uuid().safeParse(query.draft).success) {
        notFound();
    }
    const [draft] = typeof query.draft === "string"
        ? await draftsFor(projectId, query.draft)
        : [];
    if (query.draft && !draft) {
        notFound();
    }
    const title = await releaseTitle(query);
    const base = "/admin/organizations/" + orgId;
    const path = base + "/projects/" + project.id;
    const filters = releaseFilters({ ...query, channel: query.filterChannel });

    return (
        <ProjectPage
            organizationId={orgId}
            projectId={project.id}
            title={title}
            breadcrumbs={[
                { label: orgs("title"), href: "/admin" },
                { label: org.name, href: base },
                { label: projects("title"), href: base + "/projects" },
                { label: project.name, href: path },
                { label: nav("releases"), href: path + "/releases" + filterSuffix(filters) },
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
                        item.channelId === draft?.channelId ||
                        !profile ||
                        !Object.keys(profile.channels).length ||
                        (
                            Object.hasOwn(profile.channels, item.channel) &&
                            profile.channels[item.channel] !== "nightly"
                        ),
                )}
                targets={targets.filter((target) => target.delivery === "direct")}
                filters={filters}
                initialChannel={Array.isArray(query.channel)
                    ? ""
                    : query.channel}
            />
        </ProjectPage>
    );
}
