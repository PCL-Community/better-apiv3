"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";
import type { SigningKeyDto } from "@/modules/signing/schemas";
import { CopyIcon, KeyIcon, PlusIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    IconButton,
    Label,
    SegmentedControl,
    Text,
    Textarea,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

type PendingStateChange = {
    key: SigningKeyDto;
    targetState: "retired" | "revoked";
};

function formatKeyId(keyId: string): string {
    return keyId.length > 24
        ? `${keyId.slice(0, 12)}…${keyId.slice(-8)}`
        : keyId;
}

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
    const [stateChange, setStateChange] = useState<PendingStateChange | null>(null);
    const [statePending, setStatePending] = useState(false);

    const columns: Column<SigningKeyDto>[] = [
        {
            id: "scheme",
            header: "方案",
            rowHeader: true,
            renderCell: (key) => <Label variant="accent">{key.scheme}</Label>,
        },
        {
            id: "keyId",
            header: "Key ID",
            renderCell: (key) => (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <code className="gh-code" title={key.keyId}>
                        {formatKeyId(key.keyId)}
                    </code>
                    <IconButton
                        aria-label={`复制 Key ID ${key.keyId}`}
                        title="复制完整 Key ID"
                        icon={CopyIcon}
                        size="small"
                        variant="invisible"
                        onClick={async () => {
                            if (await copyText(key.keyId)) {
                                showFlash("Key ID 已复制", "success");
                            } else {
                                showFlash("复制失败，请允许剪贴板权限后重试", "danger");
                            }
                        }}
                    />
                </span>
            ),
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
            renderCell: (key) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(key.createdAt)}
                </Text>
            ),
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
                            <Button
                                size="small"
                                variant="invisible"
                                onClick={() => setStateChange({ key, targetState: "retired" })}
                            >
                                停用
                            </Button>
                        )
                        : null}
                    {key.state !== "revoked"
                        ? (
                            <Button
                                size="small"
                                variant="danger"
                                onClick={() => setStateChange({ key, targetState: "revoked" })}
                            >
                                撤销
                            </Button>
                        )
                        : null}
                </span>
            ),
        });
    }

    async function confirmStateChange() {
        if (!stateChange || statePending) {
            return;
        }
        setStatePending(true);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/signing-keys/${stateChange.key.keyId}`,
                { method: "PATCH", body: JSON.stringify({ state: stateChange.targetState }) },
            );
            showFlash(
                stateChange.targetState === "revoked"
                    ? "签名密钥已撤销"
                    : "签名密钥已停用",
                "success",
            );
            setStateChange(null);
            router.refresh();
        } catch (updateError) {
            showFlash(updateError instanceof Error
                ? updateError.message
                : "更新失败", "danger");
        } finally {
            setStatePending(false);
        }
    }

    async function create() {
        if (!publicKey.trim() || pending) {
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
                            <Button
                                variant="primary"
                                leadingVisual={PlusIcon}
                                onClick={() => {
                                    setError(null);
                                    setOpen(true);
                                }}
                            >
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
                        subtitle="仅提交 PEM 格式的公开密钥；私钥应始终保留在 CI 或离线签名环境中。"
                        confirmLabel="登记"
                        width="xlarge"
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
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <FormControl disabled={pending}>
                                <FormControl.Label>签名方案</FormControl.Label>
                                <SegmentedControl
                                    aria-label="签名方案"
                                    fullWidth
                                    onChange={(index) => {
                                        if (!pending) {
                                            setScheme(index === 0
                                                ? "ml-dsa-87"
                                                : "rsa-4096");
                                        }
                                    }}
                                >
                                    <SegmentedControl.Button selected={scheme === "ml-dsa-87"}>
                                        ML-DSA-87
                                    </SegmentedControl.Button>
                                    <SegmentedControl.Button selected={scheme === "rsa-4096"}>
                                        RSA-4096
                                    </SegmentedControl.Button>
                                </SegmentedControl>
                                <FormControl.Caption>
                                    {scheme === "ml-dsa-87"
                                        ? "NIST 后量子数字签名算法，作为发布清单的主签名方案。"
                                        : "传统高强度签名算法，用于与 ML-DSA-87 组成双签兼容校验。"}
                                </FormControl.Caption>
                            </FormControl>
                            <FormControl disabled={pending}>
                                <FormControl.Label>公钥（SPKI PEM）</FormControl.Label>
                                <Textarea
                                    block
                                    rows={8}
                                    resize="vertical"
                                    style={{
                                        fontFamily: "var(--fontStack-monospace)",
                                        fontSize: 12,
                                    }}
                                    placeholder={"-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"}
                                    value={publicKey}
                                    onChange={(event) => setPublicKey(event.target.value)}
                                />
                                <FormControl.Caption>
                                    <span style={{
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 4,
                                    }}>
                                        <KeyIcon size={12}/>
                                        <span>系统会自动计算 SPKI SHA-256 指纹作为 Key ID。</span>
                                    </span>
                                </FormControl.Caption>
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {stateChange
                ? (
                    <ConfirmDialog
                        title={stateChange.targetState === "revoked"
                            ? "撤销签名公钥"
                            : "停用签名公钥"}
                        confirmLabel={stateChange.targetState === "revoked"
                            ? "确认撤销"
                            : "确认停用"}
                        confirmButtonType={stateChange.targetState === "revoked"
                            ? "danger"
                            : "primary"}
                        pending={statePending}
                        onCancel={() => {
                            if (!statePending) {
                                setStateChange(null);
                            }
                        }}
                        onConfirm={() => void confirmStateChange()}
                    >
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">签名方案</span>
                                <span className="gh-dialog-kv-value">
                                    <Label variant="accent">{stateChange.key.scheme}</Label>
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">Key ID</span>
                                <span className="gh-dialog-kv-value">
                                    <code className="gh-code">{stateChange.key.keyId}</code>
                                </span>
                            </div>
                        </div>
                        <Text>
                            {stateChange.targetState === "revoked"
                                ? "撤销操作不可逆。撤销后该公钥将无法再用于验证任何新签名或续签。"
                                : "停用后该公钥将不再用于新的发布准备，但不会破坏历史已验证签名。"}
                        </Text>
                    </ConfirmDialog>
                )
                : null}
        </div>
    );
}
