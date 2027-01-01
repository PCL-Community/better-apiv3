import { createFileRoute } from "@tanstack/react-router";

import { organizationOf } from "@/features/security/accounts";

export const Route = createFileRoute("/admin/_shell/organizations/$orgId")({
    beforeLoad: ({ context, params }) => ({
        organization: organizationOf(context.account, params.orgId),
    }),
});
