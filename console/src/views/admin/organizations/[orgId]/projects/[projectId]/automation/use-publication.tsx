import { useFlash } from "@/components/admin/flash";
import { localizeApiError } from "@/i18n/errors";
import { confirmAction } from "@/lib/api";
import { settingsFor } from "@/client/releases";
import type { Plan } from "@/client/release-model";
import { useTranslations } from "use-intl";
import { usePageQueries } from "@/client/queries";
import { useRefresh } from "@/client/navigation";
import { useEffect, useState } from "react";
import type { PublicationAccess } from "./access";
import { getDeviceKey } from "./device";
import { DeviceDialog, ExportDialog } from "./release-dialogs";

type Dashboard = Awaited<ReturnType<typeof settingsFor>>;

export type { Plan };

type Action = "device" | "export";
type Content = { action: Action; data: Dashboard };

type RefreshSchedule = {
    active: boolean;
    scheduled?: boolean;
    paused?: boolean;
    target?: "plans" | "release-settings" | "both";
};

export function usePublicationRefresh({
    active,
    scheduled,
    paused,
    target = "plans",
}: RefreshSchedule) {
    const refresh = useRefresh();

    useEffect(() => {
        if ((!active && !scheduled) || paused) {
            return;
        }

        const timer = window.setInterval(
            () => {
                if (document.hidden) {
                    return;
                }

                if (target === "both") {
                    void refresh("plans", "release-settings");
                } else {
                    void refresh(target);
                }
            },
            active ? 10_000 : 60_000,
        );

        return () => window.clearInterval(timer);
    }, [active, scheduled, paused, refresh, target]);
}

export function usePublication(access: PublicationAccess) {
    const t = useTranslations("Automation");
    const errors = useTranslations("ApiErrors");
    const { showFlash } = useFlash();
    const refresh = useRefresh();
    const { read } = usePageQueries();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const [device, setDevice] = useState("");
    const [content, setContent] = useState<Content | null>(null);
    const project = access?.scope.projectId;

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
                settingsFor(read, access!.scope.projectId),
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
            const command = action === "retry" && plan.recovery ? "recover" : action;
            const base = action === "pause" || action === "retry-follow-ups";
            const id = base ? plan.id : plan.commandId;
            const revision = base ? plan.revision : plan.commandRevision;

            await confirmAction(
                `/control/projects/${project}/plans/${id}`,
                { edit: { id, revision, action: command } },
                { action: command, labels: [plan.channelName, plan.version] },
            );

            await refresh("plans", "release-settings");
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
                    projectId={access.scope.projectId}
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
