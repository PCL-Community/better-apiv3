import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { invalidateProject, projectKey, queryClient, refreshAfterWrite } from "@/app/query-client";
import { useFlash } from "@/components/flash";
import type { ProjectScope } from "@/features/projects/queries";
import { confirmAction } from "@/features/security/confirmation";
import { localizeApiError } from "@/i18n/errors";

import type { PublicationAccess } from "./access";
import { getDeviceKey } from "./device";
import type { Plan } from "./model";
import { DeviceDialog, ExportDialog } from "./release-dialogs";
import { releaseOptions, settingsFor } from "./settings";

type Dashboard = Awaited<ReturnType<typeof settingsFor>>;

export type { Plan };

type Action = "device" | "export";
type Content = { action: Action; data: Dashboard };

export function usePolicyPolling(
    scope: ProjectScope,
    { active, scheduled, paused }: { active: boolean; scheduled?: boolean; paused?: boolean },
) {
    const interval = paused ? false : active ? 10_000 : scheduled ? 60_000 : false;
    useQuery({
        ...releaseOptions(scope),
        enabled: !!interval,
        refetchInterval: interval,
        refetchOnMount: false,
        staleTime: Infinity,
    });
}

export function usePublication(access: PublicationAccess) {
    const t = useTranslations("Automation");
    const errors = useTranslations("ApiErrors");
    const { showFlash } = useFlash();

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
                queryClient
                    .query(releaseOptions(access!.scope))
                    .then((s) => settingsFor(s, access!.scope.projectId)),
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

    const command = useMutation({
        mutationKey: access ? [...projectKey(access.scope), "plans"] : [],
        mutationFn: async ({
            plan,
            action,
        }: {
            plan: Plan;
            action: "retry" | "cancel" | "pause" | "retry-follow-ups";
        }) => {
            const command = action === "retry" && plan.recovery ? "recover" : action;
            const base = action === "pause" || action === "retry-follow-ups";
            const id = base ? plan.id : plan.commandId;
            const revision = base ? plan.revision : plan.commandRevision;

            await confirmAction<"changePlan">(
                `/control/projects/${project}/plans/${id}`,
                { edit: { id, revision, action: command } },
                { action: command, labels: [plan.channelName, plan.version] },
            );
        },
        onSettled: refreshAfterWrite(async () => {
            if (access) {
                await invalidateProject(
                    access.scope,
                    "plans",
                    "release-settings",
                    "overview",
                    "distribution",
                );
            }
        }),
    });

    function control(plan: Plan, action: Parameters<typeof command.mutate>[0]["action"]) {
        return run(() => command.mutateAsync({ plan, action }));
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
