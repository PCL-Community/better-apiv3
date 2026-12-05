"use client";

import { apiFetch } from "@/lib/api";
import type { ArtifactMirrorStateDto } from "@/modules/releases/schemas";
import { Banner, Button, Dialog, Label, Text } from "@primer/react";
import { useEffect, useState } from "react";

type MirrorState = ArtifactMirrorStateDto;

const STATE_LABELS: Record<string, string> = {
    pending: "等待同步",
    syncing: "同步中",
    ready: "已就绪",
    failed: "同步失败",
};

export function MirrorStateDialog(
    {
        organizationId,
        projectId,
        releaseId,
        artifactId,
        onClose,
    }: {
        organizationId: string;
        projectId: string;
        releaseId: string;
        artifactId: string;
        onClose: () => void;
    },
) {
    const [items, setItems] = useState<MirrorState[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [reload, setReload] = useState(0);
    const [resyncing, setResyncing] = useState<string | null>(null);

    useEffect(() => {
        void apiFetch<{ items: MirrorState[] }>(
            `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${releaseId}/artifacts/${artifactId}/mirrors`,
        )
            .then((result) => setItems(result.items))
            .catch((loadError) =>
                setError(loadError instanceof Error
                    ? loadError.message
                    : "加载镜像状态失败"),
            );
    }, [artifactId, organizationId, projectId, releaseId, reload]);

    async function resync(mirrorId: string) {
        setResyncing(mirrorId);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${releaseId}/artifacts/${artifactId}/mirrors/${mirrorId}/resync`,
                { method: "POST" },
            );
            setReload((value) => value + 1);
        } catch (resyncError) {
            setError(resyncError instanceof Error
                ? resyncError.message
                : "重新同步失败");
        } finally {
            setResyncing(null);
        }
    }

    return (
        <Dialog
            title="镜像同步状态"
            width="medium"
            onClose={onClose}
            footerButtons={[{ content: "关闭", onClick: onClose }]}
        >
            <div style={{ display: "grid", gap: 10 }}>
                {error
                    ? <Banner variant="critical" title={error}/>
                    : null}
                {items === null && !error
                    ? <Text size="small">正在加载...</Text>
                    : null}
                {items?.length === 0
                    ? <Text size="small">没有启用的镜像</Text>
                    : null}
                {items?.map((item) => (
                    <div
                        key={item.mirrorId}
                        style={{
                            alignItems: "center",
                            border: "1px solid var(--borderColor-default)",
                            borderRadius: "var(--borderRadius-medium)",
                            display: "flex",
                            gap: 8,
                            justifyContent: "space-between",
                            padding: 10,
                        }}
                    >
                        <span style={{ display: "grid", gap: 2 }}>
                            <Text weight="semibold">{item.name}</Text>
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                {item.kind.toUpperCase()}
                                {item.required
                                    ? " · 必需"
                                    : ""}
                            </Text>
                            {item.errorCode
                                ? (
                                    <Text size="small" style={{ color: "var(--fgColor-danger)" }}>
                                        {item.errorCode}
                                    </Text>
                                )
                                : null}
                        </span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                            <Label
                                variant={
                                    item.state === "ready"
                                        ? "success"
                                        : item.state === "failed"
                                            ? "danger"
                                            : item.state === "syncing"
                                                ? "attention"
                                                : "secondary"
                                }
                            >
                                {STATE_LABELS[item.state] ?? item.state}
                            </Label>
                            {item.state === "failed" || item.state === "pending"
                                ? (
                                    <Button
                                        size="small"
                                        variant="invisible"
                                        loading={resyncing === item.mirrorId}
                                        onClick={() => void resync(item.mirrorId)}
                                    >
                                        重新同步
                                    </Button>
                                )
                                : null}
                        </span>
                    </div>
                ))}
            </div>
        </Dialog>
    );
}
