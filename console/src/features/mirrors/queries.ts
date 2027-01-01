import { queryOptions, useMutation } from "@tanstack/react-query";

import { apiFetch, post } from "@/api/client";
import type { Payload, ResultOf } from "@/api/contract";
import { invalidateProject, projectKey, refreshAfterWrite } from "@/app/query-client";
import { useProjectScope, type ProjectScope } from "@/features/projects/queries";
import { confirmAction } from "@/features/security/confirmation";

export type MirrorTask = ResultOf<"mirrors">["items"][number]["tasks"][number];
export type StorageMirrorDto = ResultOf<"mirrors">["items"][number] & {
    kind: "ftp" | "http";
    publicBaseUrl: string;
    groupName: string;
    syncStatus:
        "ready" | "failed" | "cancelled" | "pending" | "idle" | "syncing" | "retrying" | undefined;
};

type Mirror = ResultOf<"mirrors">["items"][number];

function status(mirror: Mirror): StorageMirrorDto["syncStatus"] {
    const states = new Set(mirror.tasks.map((task) => task.state));

    if (states.has("failed") || states.has("uncertain")) {
        return "failed";
    }

    if (states.has("running")) {
        return "syncing";
    }

    if (states.has("retrying")) {
        return "retrying";
    }

    if (states.has("queued")) {
        return "pending";
    }

    if (states.has("cancelled")) {
        return "cancelled";
    }

    if (mirror.total === 0) {
        return "idle";
    }

    return mirror.ready === mirror.total ? "ready" : "pending";
}

export function mirrorOptions(scope: ProjectScope) {
    return queryOptions({
        queryKey: [...projectKey(scope), "mirrors"],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"mirrors">>(`/control/projects/${scope.projectId}/mirrors`, {
                signal,
            }),
        select: ({ items }): StorageMirrorDto[] => {
            return items.map((item) => ({
                ...item,
                kind: item.mode === "http" ? "http" : "ftp",
                groupName: item.group,
                publicBaseUrl: item.publicUrl,
                syncStatus: status(item),
            }));
        },
        staleTime: 5000,
    });
}

type MirrorForm = Pick<
    StorageMirrorDto,
    | "name"
    | "kind"
    | "endpoint"
    | "hostKey"
    | "priority"
    | "enabled"
    | "required"
    | "groupName"
    | "publicBaseUrl"
> & {
    username?: string;
    password?: string;
};

function saveMirror(projectId: string, form: MirrorForm, existing: StorageMirrorDto | null) {
    const endpoint = form.kind === "ftp" ? form.endpoint?.trim() : null;
    const mode = form.kind === "http" ? "http" : endpoint?.startsWith("sftp://") ? "sftp" : "ftps";

    const settings = {
        name: form.name.trim(),
        mode,
        endpoint,
        publicUrl: form.publicBaseUrl.trim(),
        group: form.groupName.trim(),
        priority: form.priority,
        enabled: form.enabled,
        required: form.required,
        hostKey: mode === "sftp" ? form.hostKey?.trim() : null,
        username: endpoint && form.username ? form.username : null,
        password: endpoint && form.password ? form.password : null,
    };

    return confirmAction<"editMirror">(
        `/control/projects/${projectId}/mirrors`,
        {
            edit: {
                kind: "save",
                id: existing?.id ?? crypto.randomUUID(),
                revision: existing?.revision ?? 0,
                settings,
            },
        } satisfies Payload<"editMirror">,
        { action: "mirrors", labels: [settings.name, settings.publicUrl] },
    );
}

function removeMirror(projectId: string, mirror: StorageMirrorDto) {
    return confirmAction<"editMirror">(
        `/control/projects/${projectId}/mirrors`,
        {
            edit: { kind: "remove", id: mirror.id, revision: mirror.revision },
        } satisfies Payload<"editMirror">,
        { action: "removeMirror", labels: [mirror.name, mirror.publicBaseUrl] },
    );
}

function syncMirror(projectId: string, mirror: StorageMirrorDto) {
    return confirmAction<"editMirror">(
        `/control/projects/${projectId}/mirrors`,
        {
            edit: { kind: "sync", id: mirror.id, revision: mirror.revision },
        } satisfies Payload<"editMirror">,
        { action: "syncMirror", labels: [mirror.name, mirror.publicBaseUrl] },
    );
}

export function useMirrorEdits() {
    const scope = useProjectScope();
    const { projectId } = scope;
    const onSettled = refreshAfterWrite(() =>
        invalidateProject(scope, "mirrors", "overview", "summary", "release-settings"),
    );
    const save = useMutation({
        mutationFn: ({ form, editing }: { form: MirrorForm; editing: StorageMirrorDto | null }) =>
            saveMirror(projectId, form, editing),
        onSettled,
    });
    const remove = useMutation({
        mutationFn: (mirror: StorageMirrorDto) => removeMirror(projectId, mirror),
        onSettled,
    });
    const probe = useMutation({
        mutationFn: (url: string) =>
            post<ResultOf<"probeMirror">>(`/control/projects/${projectId}/mirrors/probe`, {
                url,
            } satisfies Payload<"probeMirror">),
    });
    return { save, remove, probe };
}

export function useMirrorSync() {
    const scope = useProjectScope();
    return useMutation({
        mutationFn: (mirror: StorageMirrorDto) => syncMirror(scope.projectId, mirror),
        onSettled: refreshAfterWrite(() => invalidateProject(scope, "mirrors")),
    });
}
