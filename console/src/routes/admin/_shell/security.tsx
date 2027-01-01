import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { Failure } from "@/app/route-error";
import { securityOptions } from "@/features/security/accounts";
import { SecuritySettings } from "@/features/security/security-settings";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute("/admin/_shell/security")({
    errorComponent: Failure,
    loader: async ({ context }) => {
        await context.queryClient.query(securityOptions);
    },
    component: Screen,
});

function Screen() {
    const { data } = useSuspenseQuery(securityOptions);
    const title = useTranslations("Nav")("accountSecurity");
    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage title={title}>
                <SecuritySettings summary={data} />
            </AdminPage>
        </>
    );
}
