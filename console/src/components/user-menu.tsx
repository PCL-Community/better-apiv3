"use client";

import { useFlash } from "@/components/admin/flash";
import { useMobileLayout } from "@/components/admin/use-mobile-layout";
import { endSudo, signOut as endSession, sudoStatus } from "@/client/accounts";
import { securityChannel } from "@/lib/api";
import { BookIcon, LockIcon, ShieldLockIcon, SignOutIcon, SyncIcon } from "@primer/octicons-react";
import { ActionList, ActionMenu, Avatar } from "@primer/react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

function useSudoCountdown(organizationId?: string) {
    const [remaining, setRemaining] = useState(0);
    const [unavailable, setUnavailable] = useState(false);
    const retry = useRef<() => void>(undefined);

    useEffect(() => {
        setRemaining(0);
        setUnavailable(false);
        if (!organizationId) {
            return;
        }

        const channel = securityChannel();
        let request: AbortController | undefined;
        let tickTimer: number | undefined;
        let refreshTimer: number | undefined;

        function cancelRefresh() {
            request?.abort();
            window.clearTimeout(refreshTimer);
        }

        const refresh = async () => {
            cancelRefresh();
            if (document.hidden) {
                window.clearTimeout(tickTimer);
                setRemaining(0);
                return;
            }

            request = new AbortController();
            const { signal } = request;
            const started = performance.now();

            try {
                const { remainingSeconds } = await sudoStatus(organizationId, signal);
                if (signal.aborted) {
                    return;
                }

                setUnavailable(false);
                const deadline = started + remainingSeconds * 1000;
                const tick = () => {
                    const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
                    setRemaining(seconds);
                    if (seconds > 0) {
                        tickTimer = window.setTimeout(tick, 1000);
                    }
                };

                window.clearTimeout(tickTimer);
                tick();
                if (remainingSeconds > 30) {
                    refreshTimer = window.setTimeout(refresh, 30_000);
                }
            } catch {
                if (!signal.aborted) {
                    setUnavailable(true);
                    refreshTimer = window.setTimeout(refresh, 5_000);
                }
            }
        };

        retry.current = refresh;
        void refresh();
        channel?.addEventListener("message", refresh);
        document.addEventListener("visibilitychange", refresh);

        return () => {
            retry.current = undefined;
            channel?.close();
            cancelRefresh();
            window.clearTimeout(tickTimer);
            document.removeEventListener("visibilitychange", refresh);
        };
    }, [organizationId]);

    return {
        remaining:
            remaining > 0
                ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`
                : null,
        unavailable,
        retry: () => retry.current?.(),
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
    const [pending, setPending] = useState(false);
    const [open, setOpen] = useState(false);
    const { remaining, unavailable, retry } = useSudoCountdown(open ? organizationId : undefined);

    async function exitSudo() {
        if (!organizationId || pending) {
            return;
        }

        setPending(true);
        try {
            await endSudo(organizationId);
            showFlash(t("sudoEnded"), "success");
        } catch {
            showFlash(t("endSudoFailed"), "danger");
        } finally {
            setPending(false);
        }
    }

    async function signOut() {
        if (pending) {
            return;
        }
        setPending(true);

        try {
            await endSession();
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
                    <ActionList.LinkItem href="/admin/security">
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
