import type { Payload } from "./contract";
import type { Read } from "./queries";
import { confirmAction } from "@/lib/api";
import type { MirrorTask, StorageMirrorDto } from "./types";

type Mirror = Pick<
    StorageMirrorDto,
    | "id"
    | "revision"
    | "name"
    | "endpoint"
    | "hostKey"
    | "priority"
    | "enabled"
    | "required"
    | "hasCredentials"
> & {
    mode: "ftps" | "sftp" | "http";
    group: string;
    publicUrl: string;
    tasks: MirrorTask[];
    total: number;
    ready: number;
};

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

export async function listStorageMirrors(
    read: Read,
    projectId: string,
): Promise<StorageMirrorDto[]> {
    const { items } = await read<{ items: Mirror[] }>(`/control/projects/${projectId}/mirrors`);

    return items.map((item) => ({
        ...item,
        kind: item.mode === "http" ? "http" : "ftp",
        groupName: item.group,
        publicBaseUrl: item.publicUrl,
        syncStatus: status(item),
    }));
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

export function saveMirror(projectId: string, form: MirrorForm, existing: StorageMirrorDto | null) {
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

    return confirmAction(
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

export function removeMirror(projectId: string, mirror: StorageMirrorDto) {
    return confirmAction(
        `/control/projects/${projectId}/mirrors`,
        {
            edit: { kind: "remove", id: mirror.id, revision: mirror.revision },
        } satisfies Payload<"editMirror">,
        { action: "removeMirror", labels: [mirror.name, mirror.publicBaseUrl] },
    );
}

export function syncMirror(projectId: string, mirror: StorageMirrorDto) {
    return confirmAction<{ jobs: string[] }>(
        `/control/projects/${projectId}/mirrors`,
        {
            edit: { kind: "sync", id: mirror.id, revision: mirror.revision },
        } satisfies Payload<"editMirror">,
        { action: "syncMirror", labels: [mirror.name, mirror.publicBaseUrl] },
    );
}
