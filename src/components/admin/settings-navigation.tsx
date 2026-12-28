"use client";

import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { Button } from "@primer/react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export function SettingsNavigation({
    dirty,
    pending,
    onClose,
}: {
    dirty: boolean;
    pending: boolean;
    onClose?: () => void;
}) {
    const t = useTranslations("SettingsNavigation");
    const common = useTranslations("Common");
    const router = useRouter();
    const [destination, setDestination] = useState<string | null>(null);
    const [leaving, setLeaving] = useState(false);

    useEffect(() => {
        if (!dirty || leaving) {
            return;
        }

        function beforeUnload(event: BeforeUnloadEvent) {
            event.preventDefault();
            event.returnValue = "";
        }

        function intercept(event: MouseEvent) {
            if (
                event.defaultPrevented
                || event.button !== 0
                || event.metaKey
                || event.ctrlKey
                || event.shiftKey
                || event.altKey
            ) {
                return;
            }
            const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
            if (
                !(anchor instanceof HTMLAnchorElement)
                || (anchor.target && anchor.target !== "_self")
                || anchor.hasAttribute("download")
            ) {
                return;
            }
            const url = new URL(anchor.href);
            if (
                url.origin !== location.origin
                || !/^\/admin(?:\/|$)/.test(url.pathname)
                || (url.pathname === location.pathname && url.search === location.search)
            ) {
                return;
            }
            event.preventDefault();
            if (!pending) {
                setDestination(url.pathname + url.search + url.hash);
            }
        }

        const navigation =
            "navigation" in window && window.navigation instanceof EventTarget
                ? window.navigation
                : null;

        function traverse(event: Event) {
            if (
                !event.cancelable
                || !("navigationType" in event)
                || event.navigationType !== "traverse"
                || !("destination" in event)
            ) {
                return;
            }
            const destination = event.destination as { url: string | null; sameDocument: boolean };
            if (!destination.sameDocument || !destination.url) {
                return;
            }
            const url = new URL(destination.url);
            if (url.pathname === location.pathname && url.search === location.search) {
                return;
            }
            if (pending || !window.confirm(t("editorLeaveWarning"))) {
                event.preventDefault();
            }
        }

        navigation?.addEventListener("navigate", traverse);
        window.addEventListener("beforeunload", beforeUnload);
        document.addEventListener("click", intercept, true);
        return () => {
            navigation?.removeEventListener("navigate", traverse);
            window.removeEventListener("beforeunload", beforeUnload);
            document.removeEventListener("click", intercept, true);
        };
    }, [dirty, pending, leaving, t]);

    return (
        <>
            {onClose && (
                <Button
                    type="button"
                    disabled={pending}
                    onClick={() => (dirty ? setDestination("") : onClose())}
                >
                    {common("cancel")}
                </Button>
            )}
            {destination !== null && (
                <ConfirmDialog
                    title={t("editorUnsaved")}
                    width="medium"
                    confirmLabel={t("editorDiscard")}
                    cancelLabel={t("editorContinue")}
                    onCancel={() => setDestination(null)}
                    onConfirm={() => {
                        setLeaving(true);
                        setDestination(null);
                        if (destination) {
                            router.push(destination);
                        } else {
                            onClose?.();
                        }
                    }}
                >
                    {t("editorLeaveWarning")}
                </ConfirmDialog>
            )}
        </>
    );
}
