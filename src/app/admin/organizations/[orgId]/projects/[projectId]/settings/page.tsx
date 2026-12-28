import { getTranslations } from "next-intl/server";
import ProjectSettingsPage from "./settings-page";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<{ title: string }> {
    return {
        title: (await getTranslations("Nav"))("general"),
    };
}

export default function Page(props: { params: Promise<{ orgId: string; projectId: string }> }) {
    return (
        <ProjectSettingsPage
            {...props}
            page="general"
        />
    );
}
