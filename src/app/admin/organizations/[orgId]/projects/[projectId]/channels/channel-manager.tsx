"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto } from "@/modules/projects/schemas";
import { PencilIcon, PlusIcon, TrashIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    IconButton,
    Label,
    Select,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function ChannelManager(
    {
        organizationId,
        projectId,
        channels,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        channels: ChannelDto[];
        canManage: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [slug, setSlug] = useState("");
    const [name, setName] = useState("");
    const [editChannel, setEditChannel] = useState<ChannelDto | null>(null);
    const [editName, setEditName] = useState("");
    const [editScheme, setEditScheme] = useState("minisign");
    const [deleteChannel, setDeleteChannel] = useState<ChannelDto | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function createChannel() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/channels`,
                {
                    method: "POST",
                    body: JSON.stringify({ slug: slug.trim(), name: name.trim() }),
                },
            );
            showFlash("频道已创建", "success");
            setCreateOpen(false);
            setSlug("");
            setName("");
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "创建频道失败");
        } finally {
            setPending(false);
        }
    }

    async function updateChannel() {
        if (!editChannel || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/channels/${editChannel.id}`,
                {
                    method: "PATCH",
                    body: JSON.stringify({ name: editName.trim(), signatureScheme: editScheme }),
                },
            );
            showFlash("频道已更新", "success");
            setEditChannel(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "更新频道失败");
        } finally {
            setPending(false);
        }
    }

    async function deleteChannelAction() {
        if (!deleteChannel || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/channels/${deleteChannel.id}`,
                { method: "DELETE" },
            );
            showFlash("频道已删除", "success");
            setDeleteChannel(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "删除频道失败");
        } finally {
            setPending(false);
        }
    }

    const columns: Column<ChannelDto>[] = [
        {
            id: "slug",
            header: "slug",
            rowHeader: true,
            renderCell: (channel) => <code style={{ fontSize: 12 }}>{channel.slug}</code>,
        },
        {
            id: "name",
            header: "名称",
            renderCell: (channel) => channel.name,
        },
        {
            id: "signature",
            header: "签名",
            renderCell: (channel) => (
                <span style={{ display: "inline-flex", gap: 6 }}>
          <Label variant="secondary">{channel.signaturePolicy}</Label>
          <Label variant="accent">{channel.signatureScheme}</Label>
        </span>
            ),
        },
        {
            id: "deployment",
            header: "部署",
            renderCell: (channel) =>
                channel.currentDeploymentId
                    ? (
                        <Label variant="success">已部署</Label>
                    )
                    : (
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            未部署
                        </Text>
                    ),
        },
        {
            id: "updatedAt",
            header: "更新时间",
            renderCell: (channel) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(channel.updatedAt)}
                </Text>
            ),
        },
    ];

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (channel) => (
                <span style={{ display: "inline-flex", gap: 4 }}>
          <IconButton
              aria-label="修改频道"
              title="修改频道"
              icon={PencilIcon}
              variant="invisible"
              onClick={() => {
                  setEditChannel(channel);
                  setEditName(channel.name);
                  setEditScheme(channel.signatureScheme);
                  setError(null);
              }}
          />
          <IconButton
              aria-label="删除频道"
              title="删除频道"
              icon={TrashIcon}
              variant="invisible"
              disabled={channels.length <= 1 || Boolean(channel.currentDeploymentId)}
              onClick={() => {
                  setDeleteChannel(channel);
                  setError(null);
              }}
          />
        </span>
            ),
        });
    }

    return (
        <>
            <div style={{ display: "grid", gap: 16 }}>
                <ListToolbar
                    action={
                        canManage
                            ? (
                                <Button
                                    variant="primary"
                                    leadingVisual={PlusIcon}
                                    onClick={() => {
                                        setError(null);
                                        setCreateOpen(true);
                                    }}
                                >
                                    新建频道
                                </Button>
                            )
                            : null
                    }
                />
                <AdminDataTable
                    ariaLabel="频道列表"
                    data={channels}
                    columns={columns}
                    emptyTitle="还没有频道"
                    emptyDescription="项目至少需要一个频道。"
                />
            </div>

            {createOpen
                ? (
                    <FormDialog
                        title="新建频道"
                        confirmLabel="创建频道"
                        pending={pending}
                        confirmDisabled={!slug.trim() || !name.trim()}
                        onCancel={() => {
                            if (!pending) {
                                setCreateOpen(false);
                                setSlug("");
                                setName("");
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void createChannel();
                        }}
                    >
                        <div style={{ display: "grid", gap: 16 }}>
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <FormControl disabled={pending}>
                                <FormControl.Label>slug</FormControl.Label>
                                <TextInput
                                    block
                                    value={slug}
                                    placeholder="beta"
                                    onChange={(event) => setSlug(event.target.value.toLowerCase())}
                                />
                                <FormControl.Caption>创建后不可修改。</FormControl.Caption>
                            </FormControl>
                            <FormControl disabled={pending}>
                                <FormControl.Label>名称</FormControl.Label>
                                <TextInput
                                    block
                                    value={name}
                                    placeholder="测试版"
                                    onChange={(event) => setName(event.target.value)}
                                />
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {editChannel
                ? (
                    <FormDialog
                        title="修改频道"
                        confirmLabel="保存"
                        pending={pending}
                        confirmDisabled={!editName.trim()}
                        onCancel={() => {
                            if (!pending) {
                                setEditChannel(null);
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void updateChannel();
                        }}
                    >
                        <div style={{ display: "grid", gap: 16 }}>
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <FormControl disabled={pending}>
                                <FormControl.Label>名称</FormControl.Label>
                                <TextInput
                                    block
                                    value={editName}
                                    onChange={(event) => setEditName(event.target.value)}
                                />
                            </FormControl>
                            <FormControl disabled={pending}>
                                <FormControl.Label>签名方案</FormControl.Label>
                                <Select
                                    block
                                    value={editScheme}
                                    onChange={(event) => setEditScheme(event.target.value)}
                                >
                                    <Select.Option value="minisign">minisign</Select.Option>
                                    <Select.Option value="gpg">gpg</Select.Option>
                                </Select>
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {deleteChannel
                ? (
                    <ConfirmDialog
                        title="删除频道"
                        confirmLabel="删除"
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setDeleteChannel(null);
                            }
                        }}
                        onConfirm={() => {
                            void deleteChannelAction();
                        }}
                    >
                        {error
                            ? <Banner variant="critical" title={error}/>
                            : null}
                        <Text>
                            删除频道 {deleteChannel.slug}？已部署的频道和最后一个频道不能删除。
                        </Text>
                    </ConfirmDialog>
                )
                : null}
        </>
    );
}
