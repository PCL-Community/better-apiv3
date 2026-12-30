import { AdminPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { securitySummary } from "@/modules/security/service";
import { getTranslations } from "next-intl/server";

import { SecuritySettings } from "./security-settings";

export async function generateMetadata() {
    const t = await getTranslations("Nav");
    return { title: t("accountSecurity") };
}

export default async function AccountSecurityPage() {
    const [auth, t] = await Promise.all([requireServerSession(), getTranslations("Nav")]);
    const title = t("accountSecurity");
    return (
        <AdminPage
            title={title}
            breadcrumbs={[{ label: title }]}
        >
            <SecuritySettings summary={await securitySummary(auth)} />
        </AdminPage>
    );
}
