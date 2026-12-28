import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { RepositoryScreen } from "../../repository-screen";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ orgId: string; projectId: string; format: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
    const { format } = await params;
    const t = await getTranslations("Repositories");
    return {
        title:
            format === "rpm"
                ? t("rpmConfigHeading")
                : format === "apt"
                  ? t("aptConfigHeading")
                  : t("title"),
    };
}

export default async function FormatSettingsPage({ params }: Props) {
    const { orgId, projectId, format } = await params;
    if (format !== "apt" && format !== "rpm") {
        notFound();
    }
    return (
        <RepositoryScreen
            orgId={orgId}
            projectId={projectId}
            format={format}
            settings
        />
    );
}
