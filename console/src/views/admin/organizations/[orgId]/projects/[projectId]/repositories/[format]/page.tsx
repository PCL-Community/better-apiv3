import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";
import { RepositoryScreen } from "../repository-screen";

type Props = { params: Promise<{ orgId: string; projectId: string; format: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
    const { format } = await params;
    const t = await getTranslations("Repositories");
    return { title: t("sourceTitle", { format: format.toUpperCase() }) };
}

export default async function FormatPage({ params }: Props) {
    const { orgId, projectId, format } = await params;
    if (format !== "apt" && format !== "rpm") {
        notFound();
    }

    return RepositoryScreen({ orgId, projectId, format });
}
