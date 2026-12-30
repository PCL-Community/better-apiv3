import { getOrganization, getOrganizationRole, requireAccount } from "@/client/accounts";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";
import { getOrganizationProject, listProjectChannels } from "@/client/projects";

import { currentUpdates } from "@/client/releases";
import { ProjectPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";

import type { Metadata } from "next";

import { publicationAccess } from "../automation/access";
import { ChannelManager } from "./channel-manager";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Channels");
    return {
        title: t("metaTitle"),
    };
}

export default async function ChannelsPage({
    params,
}: {
    params: Promise<{ orgId: string; projectId: string }>;
}) {
    const { orgId, projectId } = await params;
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireAccount(),
        getTranslations("Channels"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    let channels;
    try {
        [organization, role, project, channels] = await Promise.all([
            getOrganization(orgId),
            getOrganizationRole(orgId),
            getOrganizationProject(orgId, projectId),
            listProjectChannels(orgId, projectId),
        ]);
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            notFound();
        }
        throw error;
    }

    if (!role) {
        notFound();
    }

    const [access, updates] = await Promise.all([
        publicationAccess(session.user.id, project, role),
        currentUpdates(projectId),
    ]);
    return (
        <ProjectPage
            organizationId={orgId}
            projectId={projectId}
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: tProjects("title"), href: `/admin/organizations/${orgId}/projects` },
                {
                    label: project.name,
                    href: `/admin/organizations/${orgId}/projects/${projectId}`,
                },
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <ChannelManager
                organizationId={orgId}
                projectId={projectId}
                channels={channels}
                access={access}
                updates={updates}
                canManage={role !== "viewer"}
            />
        </ProjectPage>
    );
}
