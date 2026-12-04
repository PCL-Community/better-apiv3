import { AdminShell } from "@/components/admin-shell";
import { requireServerSession } from "@/infrastructure/auth/server";
import { listOrganizations } from "@/modules/organizations/service";
import React from "react";

export const dynamic = "force-dynamic";

export default async function AdminLayout(
    {
        children,
    }: Readonly<{
        children: React.ReactNode;
    }>,
) {
    const session = await requireServerSession();
    const organizations = await listOrganizations(session.user.id);

    return (
        <AdminShell
            user={{
                name: session.user.name,
                email: session.user.email,
                image: session.user.image,
            }}
            organizations={organizations.map((organization) => (
                {
                    id: organization.id,
                    slug: organization.slug,
                    name: organization.name,
                    role: organization.role,
                }
            ))}
        >
            {children}
        </AdminShell>
    );
}
