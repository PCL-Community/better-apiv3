import type { PageInput } from "@/client/queries";
import { AdminPage } from "@/components/admin-page";
import { securitySummary } from "@/client/accounts";
import { getTranslations } from "@/client/language";

import { SecuritySettings } from "./security-settings";

export async function load({ queries }: PageInput) {
    return {
        title: getTranslations("Nav")("accountSecurity"),
        summary: await securitySummary(queries.read),
    };
}

export default function AccountSecurityPage({ title, summary }: Awaited<ReturnType<typeof load>>) {
    return (
        <AdminPage
            title={title}
            breadcrumbs={[{ label: title }]}
        >
            <SecuritySettings summary={summary} />
        </AdminPage>
    );
}
