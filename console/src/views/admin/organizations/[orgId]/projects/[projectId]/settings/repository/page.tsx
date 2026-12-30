import { getTranslations } from "@/client/language";
import ProjectSettingsPage from "../settings-page";

export async function generateMetadata() {
    return {
        title: getTranslations("Nav")("repository"),
    };
}

export default function Page(props: { params: Promise<{ orgId: string; projectId: string }> }) {
    return ProjectSettingsPage({ ...props, page: "repository" });
}
