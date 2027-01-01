import { AdminPage } from "@/components/admin-page";

import type { ProjectInput } from "@/client/queries";
import { draftsFor, getBuildProfile, channelSettings } from "@/client/releases";
import { loadProject } from "@/client/projects";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

import { publicationAccess } from "../../automation/access";
import { PublishForm } from "./publish-form";
import { filterSuffix, releaseFilters, type ReleaseQuery } from "./release-filters";

function releaseTitle(query: ReleaseQuery) {
    return query.draft
        ? getTranslations("ReleaseFlow")("draftView")
        : getTranslations("Automation")("publishAction");
}

export async function load(input: ProjectInput) {
    const {
        account,
        queries: { read },
        searchParams: query,
    } = input;
    const {
        orgId,
        projectId,
        organization: org,
        project,
        targets,
        role,
    } = await loadProject(input);
    if (role !== "owner" && role !== "maintainer") {
        notFound();
    }

    const [access, channels, profile] = await Promise.all([
        publicationAccess(read, account.user.id, project, role),
        channelSettings(read, project.id),
        getBuildProfile(read, project.id),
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

    const [draft] =
        typeof query.draft === "string" ? await draftsFor(read, projectId, query.draft) : [];
    if (query.draft && !draft) {
        notFound();
    }
    return {
        title: releaseTitle(query),
        orgId,
        org,
        project,
        targets,
        access,
        channels,
        profile,
        draft,
        query,
    };
}

export default function NewReleasePage({
    title,
    orgId,
    org,
    project,
    targets,
    access,
    channels,
    profile,
    draft,
    query,
}: Awaited<ReturnType<typeof load>>) {
    const orgs = getTranslations("Orgs");
    const projects = getTranslations("Projects");
    const nav = getTranslations("Nav");
    const base = `/admin/organizations/${orgId}`;
    const path = `${base}/projects/${project.id}`;
    const filters = releaseFilters({ ...query, channel: query.filterChannel });

    return (
        <AdminPage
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
        </AdminPage>
    );
}
