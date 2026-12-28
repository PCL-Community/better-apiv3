import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { RepositoryScreen } from "./repository-screen";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    return {
        title: (await getTranslations("Repositories"))("metaTitle"),
    };
}

export default async function RepositoriesPage({
    params,
}: {
    params: Promise<{ orgId: string; projectId: string }>;
}) {
    const { orgId, projectId } = await params;
    return (
        <RepositoryScreen
            orgId={orgId}
            projectId={projectId}
        />
    );
}
