import type { ProjectInput } from "@/client/queries";
import { getTranslations } from "@/client/language";
import { loadProject } from "@/client/projects";

import { currentUpdates } from "@/client/releases";
import { AdminPage } from "@/components/admin-page";

import { publicationAccess } from "../automation/access";
import { ChannelManager } from "./channel-manager";

export async function load(input: ProjectInput) {
    const {
        account,
        queries: { read },
    } = input;
    const { orgId, projectId, project, organization, role, channels } = await loadProject(input);
    const [access, updates] = await Promise.all([
        publicationAccess(read, account.user.id, project, role),
        currentUpdates(read, projectId),
    ]);

    return {
        title: getTranslations("Channels")("metaTitle"),
        orgId,
        projectId,
        organization,
        project,
        role,
        channels,
        access,
        updates,
    };
}

export default function ChannelsPage({
    orgId,
    projectId,
    organization,
    project,
    role,
    channels,
    access,
    updates,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Channels");
    const tOrgs = getTranslations("Orgs");
    const tProjects = getTranslations("Projects");

    return (
        <AdminPage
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
        </AdminPage>
    );
}
