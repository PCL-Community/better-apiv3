import { getTranslations } from "@/client/language";
import ProjectSettingsPage from "./settings-page";

export async function generateMetadata(): Promise<{ title: string }> {
    return {
        title: getTranslations("Nav")("general"),
    };
}

export default function Page(props: { params: Promise<{ orgId: string; projectId: string }> }) {
    return ProjectSettingsPage({ ...props, page: "general" });
}
