"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { apiFetch } from "@/lib/api";
import type { SigningKeyDto } from "@/modules/signing/schemas";
import { KeyIcon, PlusIcon } from "@primer/octicons-react";
import { Button, Label, Select, Text, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function SigningKeysManager(
    {
        organizationId,
        projectId,
        initialKeys,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        initialKeys: SigningKeyDto[];
        canManage: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [open, setOpen] = useState(false);
    const [scheme, setScheme] = useState<"ml-dsa-87" | "rsa-4096">("ml-dsa-87");
    const [publicKey, setPublicKey] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const columns: Column<SigningKeyDto>[] = [
        {
            id: "scheme",
            header: "方案",
            rowHeader: true,
            renderCell: (key) => key.scheme,
        },
        {
            id: "keyId",
            header: "Key ID",
            renderCell: (key) => <code style={{ fontSize: 11 }}>{key.keyId}</code>,
        },
        {
            id: "state",
            header: "状态",
            renderCell: (key) => (
                <Label variant={key.state === "active"
                    ? "success"
                    : key.state === "revoked"
                        ? "danger"
                        : "secondary"}>
                    {key.state === "active"
                        ? "启用"
                        : key.state === "revoked"
                            ? "已撤销"
                            : "已停用"}
                </Label>
            ),
        },
        {
            id: "createdAt",
            header: "登记时间",
            renderCell: (key) => new Date(key.createdAt).toLocaleString("zh-CN"),
        },
    ];
    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (key) => (
                <span style={{ display: "inline-flex", gap: 4 }}>
                    {key.state === "active"
                        ? (
                            <Button size="small" variant="invisible"
                                    onClick={() => void update(key.keyId, "retired")}>
                                停用
                            </Button>
                        )
                        : null}
                    {key.state !== "revoked"
                        ? (
                            <Button size="small" variant="danger"
                                    onClick={() => void update(key.keyId, "revoked")}>
                                撤销
                            </Button>
                        )
                        : null}
                </span>
            ),
        });
    }

    async function update(keyId: string, state: "active" | "retired" | "revoked") {
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/signing-keys/${keyId}`,
                { method: "PATCH", body: JSON.stringify({ state }) },
            );
            showFlash("签名密钥状态已更新", "success");
            router.refresh();
        } catch (updateError) {
            showFlash(updateError instanceof Error
                ? updateError.message
                : "更新失败", "danger");
        }
    }

    async function create() {
        if (!publicKey.trim()) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/signing-keys`,
                {
                    method: "POST",
                    body: JSON.stringify({ scheme, publicKey }),
                },
            );
            showFlash("签名公钥已登记", "success");
            setOpen(false);
            setPublicKey("");
            router.refresh();
        } catch (createError) {
            setError(createError instanceof Error
                ? createError.message
                : "登记失败");
        } finally {
            setPending(false);
        }
    }

    return (
        <div style={{ display: "grid", gap: 16 }}>
            <ListToolbar
                action={
                    canManage
                        ? (
                            <Button variant="primary" leadingVisual={PlusIcon}
                                    onClick={() => setOpen(true)}>
                                登记公钥
                            </Button>
                        )
                        : null
                }
            />
            <AdminDataTable
                ariaLabel="签名密钥列表"
                data={initialKeys}
                columns={columns}
                getRowId={(key) => key.id}
                emptyTitle="还没有签名公钥"
                emptyDescription="准备发布前需要为 ML-DSA-87 和 RSA-4096 各登记一把已启用的公钥。"
            />
            {open
                ? (
                    <FormDialog
                        title="登记签名公钥"
                        confirmLabel="登记"
                        pending={pending}
                        confirmDisabled={!publicKey.trim()}
                        onCancel={() => {
                            if (!pending) {
                                setOpen(false);
                                setPublicKey("");
                                setError(null);
                            }
                        }}
                        onConfirm={() => void create()}
                    >
                        <div style={{ display: "grid", gap: 16 }}>
                            {error
                                ? <Text size="small"
                                        style={{ color: "var(--fgColor-danger)" }}>{error}</Text>
                                : null}
                            <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
                                <KeyIcon/>
                                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                    只接受公钥。私钥应保留在 CI 或离线签名环境。
                                </Text>
                            </div>
                            <Select
                                value={scheme}
                                onChange={(event) => setScheme(event.target.value as typeof scheme)}
                            >
                                <option value="ml-dsa-87">ML-DSA-87</option>
                                <option value="rsa-4096">RSA-4096</option>
                            </Select>
                            <TextInput
                                as="textarea"
                                block
                                rows={10}
                                placeholder="-----BEGIN PUBLIC KEY-----"
                                value={publicKey}
                                onChange={(event) => setPublicKey(event.target.value)}
                            />
                        </div>
                    </FormDialog>
                )
                : null}
        </div>
    );
}
