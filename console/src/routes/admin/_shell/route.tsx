import { createFileRoute, Outlet } from "@tanstack/react-router";

import { useSessionChanges } from "@/features/security/session";
import AdminLayout from "@/layouts/admin-layout";

export const Route = createFileRoute("/admin/_shell")({ component: Shell });

function Shell() {
    const { account } = Route.useRouteContext();
    useSessionChanges(account);
    return (
        <AdminLayout session={account}>
            <Outlet />
        </AdminLayout>
    );
}
