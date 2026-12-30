"use client";

import { useFlash } from "@/components/admin/flash";
import { useMobileLayout } from "@/components/admin/use-mobile-layout";
import { authClient } from "@/infrastructure/auth/client";
import { BookIcon, ShieldLockIcon, SignOutIcon } from "@primer/octicons-react";
import { ActionList, ActionMenu, Avatar } from "@primer/react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function UserMenu({
    user,
}: {
    user: { name: string; email: string; image?: string | null };
}) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const t = useTranslations("Nav");
    const mobile = useMobileLayout();
    const [pending, setPending] = useState(false);

    async function signOut() {
        if (pending) {
            return;
        }
        setPending(true);
        try {
            const { error } = await authClient.signOut({
                fetchOptions: { signal: AbortSignal.timeout(30_000) },
            });
            if (error) {
                showFlash(error.message ?? t("signOutFailed"), "danger");
                return;
            }
            router.push("/login");
            router.refresh();
        } catch {
            showFlash(t("signOutRetry"), "danger");
        } finally {
            setPending(false);
        }
    }

    const avatar = user.image ? (
        <Avatar
            src={user.image}
            alt=""
            size={20}
        />
    ) : (
        <span
            className="gh-avatar-fallback"
            style={{ width: 20, height: 20, fontSize: 11 }}
        >
            {user.name.slice(0, 1).toUpperCase()}
        </span>
    );

    return (
        <ActionMenu>
            <ActionMenu.Button
                aria-label={t("userMenu")}
                className="admin-user-menu"
                variant="invisible"
                leadingVisual={avatar}
            >
                <span className="admin-user-name">{user.name}</span>
            </ActionMenu.Button>
            <ActionMenu.Overlay align="end">
                <div className="gh-user-menu-header">
                    <span className="gh-user-menu-name">{user.name}</span>
                    <span className="gh-user-menu-email">{user.email}</span>
                </div>
                <ActionList style={{ minWidth: 220 }}>
                    <ActionList.LinkItem href="/admin/security">
                        <ActionList.LeadingVisual>
                            <ShieldLockIcon />
                        </ActionList.LeadingVisual>
                        {t("accountSecurity")}
                    </ActionList.LinkItem>
                    {mobile && (
                        <ActionList.LinkItem
                            href="/admin/docs"
                            target="_blank"
                            rel="noreferrer"
                        >
                            <ActionList.LeadingVisual>
                                <BookIcon />
                            </ActionList.LeadingVisual>
                            {t("apiDocs")}
                        </ActionList.LinkItem>
                    )}
                    <ActionList.Item
                        variant="danger"
                        disabled={pending}
                        onSelect={() => {
                            void signOut();
                        }}
                    >
                        <ActionList.LeadingVisual>
                            <SignOutIcon />
                        </ActionList.LeadingVisual>
                        {t("signOut")}
                    </ActionList.Item>
                </ActionList>
            </ActionMenu.Overlay>
        </ActionMenu>
    );
}
