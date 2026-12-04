"use client";

import { useFlash } from "@/components/admin/flash";
import { apiFetch } from "@/lib/api";
import type { AnnouncementDetailDto } from "@/modules/announcements/schemas";
import { PlusIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function CreateAnnouncementButton(
    {
        organizationId,
        projectId,
        label = "新建公告",
        variant = "primary",
    }: {
        organizationId: string;
        projectId: string;
        label?: string;
        variant?: "default" | "primary";
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [pending, setPending] = useState(false);

    async function createAnnouncement() {
        if (pending) {
            return;
        }
        setPending(true);
        try {
            const created = await apiFetch<AnnouncementDetailDto>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements`,
                { method: "POST", body: JSON.stringify({}) },
            );
            router.push(
                `/admin/organizations/${organizationId}/projects/${projectId}/announcements/${created.id}?created=1`,
            );
            router.refresh();
        } catch (error) {
            showFlash(error instanceof Error
                ? error.message
                : "创建公告失败", "danger");
        } finally {
            setPending(false);
        }
    }

    return (
        <Button
            variant={variant}
            leadingVisual={PlusIcon}
            loading={pending}
            onClick={() => {
                void createAnnouncement();
            }}
        >
            {label}
        </Button>
    );
}
