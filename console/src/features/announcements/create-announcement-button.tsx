import { PlusIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { actionSignal } from "@/app/session-events";
import { useFlash } from "@/components/flash";
import { localizeApiError } from "@/i18n/errors";

import { useCreateAnnouncement } from "./queries";

export function CreateAnnouncementButton({
    organizationId,
    projectId,
    label,
    variant = "primary",
}: {
    organizationId: string;
    projectId: string;
    label?: string;
    variant?: "default" | "primary";
}) {
    const t = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const navigate = useNavigate();
    const { showFlash } = useFlash();
    const { mutate: createDraft, isPending: pending } = useCreateAnnouncement({
        orgId: organizationId,
        projectId,
    });

    function createAnnouncement() {
        if (pending) {
            return;
        }

        const signal = actionSignal();
        createDraft(undefined, {
            onSuccess: (created) => {
                if (signal.aborted) {
                    return;
                }
                void navigate({
                    href: `/admin/organizations/${organizationId}/projects/${projectId}/announcements/${created.id}`,
                });
            },
            onError: (error) => {
                if (signal.aborted) {
                    return;
                }
                showFlash(
                    localizeApiError(error, tApiErrors, t("createAnnouncementFailed")),
                    "danger",
                );
            },
        });
    }

    return (
        <Button
            variant={variant}
            leadingVisual={PlusIcon}
            loading={pending}
            onClick={createAnnouncement}
        >
            {label ?? t("createAnnouncement")}
        </Button>
    );
}
