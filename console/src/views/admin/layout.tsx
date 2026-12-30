import type { Account } from "@/client/accounts";
import { AdminShell } from "@/components/admin-shell";
import React from "react";

export default function AdminLayout({
    session,
    children,
}: Readonly<{
    children: React.ReactNode;
    session: Account;
}>) {
    const { organizations } = session;

    return (
        <AdminShell
            user={{
                name: session.user.name,
                email: session.user.email,
                image: session.user.image,
            }}
            organizations={organizations.map((organization) => ({
                id: organization.id,
                slug: organization.slug,
                name: organization.name,
                role: organization.role,
            }))}
        >
            {children}
        </AdminShell>
    );
}
