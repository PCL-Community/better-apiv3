import { AdminPage } from "@/components/admin-page";
import { securitySummary } from "@/client/accounts";
import { getTranslations } from "@/client/language";

import { SecuritySettings } from "./security-settings";

export async function generateMetadata() {
    const t = await getTranslations("Nav");
    return { title: t("accountSecurity") };
}

export default async function AccountSecurityPage() {
    const t = getTranslations("Nav");
    const title = t("accountSecurity");

    return (
        <AdminPage
            title={title}
            breadcrumbs={[{ label: title }]}
        >
            <SecuritySettings summary={await securitySummary()} />
        </AdminPage>
    );
}
