import { createFileRoute, redirect } from "@tanstack/react-router";

import { ApiClientError } from "@/api/errors";
import { clearSession } from "@/app/query-client";
import { verifyAccount } from "@/features/security/session";

export const Route = createFileRoute("/admin")({
    beforeLoad: async ({ location: target, cause, context, params }) => {
        if (
            !Object.values(params).every(
                (value) => typeof value === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(value),
            )
        ) {
            throw new ApiClientError(404, "NOT_FOUND", "Not found");
        }

        const path = target.pathname;
        const samePage = cause === "stay" && context.currentPath() === path;
        try {
            return { account: await verifyAccount(samePage), path };
        } catch (error) {
            if (error instanceof ApiClientError && error.status === 401) {
                clearSession();
                throw redirect({
                    to: "/login",
                    search: { destination: target.pathname + target.searchStr },
                    replace: true,
                });
            }
            throw error;
        }
    },
});
