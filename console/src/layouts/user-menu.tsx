import { BookIcon, LockIcon, ShieldLockIcon, SignOutIcon, SyncIcon } from "@primer/octicons-react";
import { ActionList, ActionMenu, Avatar } from "@primer/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";

import { useFlash } from "@/components/flash";
import ConsoleLink from "@/components/router-link";
import { useMobileLayout } from "@/components/use-mobile-layout";
import { endSudo, signOut as endSession, sudoOptions } from "@/features/security/accounts";

function useSudoCountdown(organizationId?: string) {
    const [remaining, setRemaining] = useState(0);

    const { data, isError, refetch } = useQuery(sudoOptions(organizationId));
    useEffect(() => {
        if (!data) {
            return;
        }
        let timer: number | undefined;
        const tick = () => {
            const next = Math.max(0, Math.ceil((data.deadline - performance.now()) / 1000));
            setRemaining(next);
            if (next > 0) {
                timer = window.setTimeout(tick, 1000);
            }
        };
        tick();
        return () => window.clearTimeout(timer);
    }, [data]);
    return {
        remaining:
            data && remaining > 0
                ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`
                : null,
        unavailable: isError,
        retry: () => void refetch(),
    };
}

export function UserMenu({
    user,
    organizationId,
}: {
    user: { name: string; email: string; image?: string | null };
    organizationId?: string;
}) {
    const { showFlash } = useFlash();
    const t = useTranslations("Nav");
    const mobile = useMobileLayout();
    const exit = useMutation({ mutationFn: endSudo });
    const logout = useMutation({ mutationFn: endSession });
    const pending = exit.isPending || logout.isPending;
    const [open, setOpen] = useState(false);
    const { remaining, unavailable, retry } = useSudoCountdown(open ? organizationId : undefined);

    async function exitSudo() {
        if (!organizationId || pending) {
            return;
        }

        try {
            await exit.mutateAsync(organizationId);
            showFlash(t("sudoEnded"), "success");
        } catch {
            showFlash(t("endSudoFailed"), "danger");
        }
    }

    async function signOut() {
        if (pending) {
            return;
        }

        try {
            await logout.mutateAsync();
        } catch {
            showFlash(t("signOutRetry"), "danger");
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
        <ActionMenu
            open={open}
            onOpenChange={setOpen}
        >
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
                    <ActionList.LinkItem
                        as={ConsoleLink}
                        href="/admin/security"
                    >
                        <ActionList.LeadingVisual>
                            <ShieldLockIcon />
                        </ActionList.LeadingVisual>
                        {t("accountSecurity")}
                    </ActionList.LinkItem>
                    {unavailable && (
                        <ActionList.Item
                            disabled={pending}
                            onSelect={(event) => {
                                event.preventDefault();
                                retry();
                            }}
                        >
                            <ActionList.LeadingVisual>
                                <SyncIcon />
                            </ActionList.LeadingVisual>
                            {t("retrySudo")}
                            <ActionList.Description variant="block">
                                {t("sudoUnavailable")}
                            </ActionList.Description>
                        </ActionList.Item>
                    )}
                    {(remaining || unavailable) && (
                        <ActionList.Item
                            disabled={pending}
                            onSelect={() => void exitSudo()}
                        >
                            <ActionList.LeadingVisual>
                                <LockIcon />
                            </ActionList.LeadingVisual>
                            {t("endSudo")}
                            {remaining && (
                                <ActionList.Description
                                    variant="block"
                                    style={{ fontVariantNumeric: "tabular-nums" }}
                                >
                                    {t("sudoRemaining", { time: remaining })}
                                </ActionList.Description>
                            )}
                        </ActionList.Item>
                    )}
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
