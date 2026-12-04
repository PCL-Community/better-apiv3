"use client";

import { useFlash } from "@/components/admin/flash";
import { apiFetch } from "@/lib/api";
import type { OrganizationDto } from "@/modules/organizations/schemas";
import { Banner, Button, FormControl, Text, TextInput } from "@primer/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function OrganizationSettingsForm(
    {
        organization,
        canManage,
    }: {
        organization: OrganizationDto;
        canManage: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [name, setName] = useState(organization.name);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const disabled = pending || !canManage || name.trim().length === 0;

    return (
        <form
            style={{ display: "grid", gap: 16, maxWidth: 560 }}
            onSubmit={async (event) => {
                event.preventDefault();
                if (disabled) {
                    return;
                }

                setPending(true);
                setError(null);
                try {
                    await apiFetch<OrganizationDto>(
                        `/api/v3/organizations/${organization.id}`,
                        {
                            method: "PATCH",
                            body: JSON.stringify({ name: name.trim() }),
                        },
                    );
                    showFlash("组织名称已更新", "success");
                    router.refresh();
                } catch (submitError) {
                    setError(submitError instanceof Error
                        ? submitError.message
                        : "更新失败");
                } finally {
                    setPending(false);
                }
            }}
        >
            {error
                ? <Banner variant="critical" title={error}/>
                : null}
            <FormControl disabled={!canManage || pending}>
                <FormControl.Label>展示名称</FormControl.Label>
                <TextInput
                    block
                    value={name}
                    maxLength={100}
                    onChange={(event) => setName(event.target.value)}
                />
            </FormControl>
            <div style={{ display: "grid", gap: 4 }}>
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    slug
                </Text>
                <Text>
                    <code>{organization.slug}</code>
                </Text>
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    创建后固定，避免破坏已有 API 路径。
                </Text>
            </div>
            <div style={{ display: "grid", gap: 4 }}>
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    策略版本
                </Text>
                <Text>{organization.policyVersion}</Text>
            </div>
            {canManage
                ? (
                    <div>
                        <Button type="submit" variant="primary" disabled={disabled}
                                loading={pending}>
                            保存设置
                        </Button>
                    </div>
                )
                : (
                    <Banner variant="info" title="当前角色只能查看组织设置"/>
                )}
        </form>
    );
}
