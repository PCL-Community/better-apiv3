import { useFlash } from "@/components/admin/flash";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import type { settingsFor } from "@/modules/automation/service";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { PublicationAccess } from "./access";
import { getDeviceKey } from "./device";
import { DeviceDialog, ExportDialog } from "./release-dialogs";

type Dashboard = Awaited<ReturnType<typeof settingsFor>>;
export type Plan = Dashboard["items"][number];
type Action = "device" | "export";
type Content = { action: Action; data: Dashboard };

export function useRefreshPlans(active: boolean, scheduled: boolean, paused: boolean) {
    const router = useRouter();
    useEffect(() => {
        if ((!active && !scheduled) || paused) {
            return;
        }
        const timer = window.setInterval(
            () => {
                if (!document.hidden) {
                    router.refresh();
                }
            },
            active ? 10000 : 60000,
        );
        return () => window.clearInterval(timer);
    }, [active, scheduled, paused, router]);
}

export function usePublication(access: PublicationAccess) {
    const t = useTranslations("Automation");
    const errors = useTranslations("ApiErrors");
    const { showFlash } = useFlash();
    const router = useRouter();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const [device, setDevice] = useState("");
    const [content, setContent] = useState<Content | null>(null);
    const base = access
        ? `/organizations/${access.scope.orgId}/projects/${access.scope.projectId}`
        : "";
    const api = `/api/v3${base}/automation`;

    async function run(doWork: () => Promise<void>) {
        if (!access || pending) {
            return;
        }
        setError("");
        setPending(true);
        try {
            await doWork();
        } catch (e) {
            const message = localizeApiError(e, errors, t("failedAction"));
            if (content) {
                setError(message);
            } else {
                showFlash(message, "danger");
            }
        } finally {
            setPending(false);
        }
    }

    async function readDevice(create = false) {
        if (!access) {
            throw new Error(t("deviceError"));
        }
        const key = await getDeviceKey(access.deviceId, create).catch(() => {
            throw new Error(t("deviceError"));
        });
        setDevice(key);
        return key;
    }

    function open(action: Action) {
        return run(async () => {
            const [data] = await Promise.all([
                apiFetch<Dashboard>(api),
                action === "device" ? readDevice() : null,
            ]);
            setContent({ action, data });
        });
    }

    function close() {
        if (!pending) {
            setContent(null);
        }
    }

    function control(plan: Plan, action: "retry" | "cancel" | "pause" | "retry-follow-ups") {
        return run(async () => {
            await apiFetch(`${api}/${plan.channelId}/plans/${plan.id}/${action}`, {
                method: "POST",
            });
            router.refresh();
        });
    }

    function renderDialog() {
        if (!access || !content) {
            return null;
        }
        const { action, data } = content;
        if (action === "export" && access.owner) {
            return (
                <ExportDialog
                    revision={(data.delegation?.revision ?? 0) + 1}
                    policies={data.policies}
                    project={access.scope.project}
                    onClose={close}
                />
            );
        }
        return (
            <DeviceDialog
                device={device}
                channels={data.channels}
                onClose={close}
                pending={pending}
                error={error}
                onCreate={() =>
                    void run(async () => {
                        await readDevice(true);
                    })
                }
            />
        );
    }

    return { open, pending, control, dialog: renderDialog() };
}
