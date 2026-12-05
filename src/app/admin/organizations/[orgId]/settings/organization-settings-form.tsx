"use client";

import { useFlash } from "@/components/admin/flash";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import type { OrganizationDto } from "@/modules/organizations/schemas";
import { CopyIcon, GearIcon } from "@primer/octicons-react";
import { Banner, Button, FormControl, IconButton, Label, Text, TextInput } from "@primer/react";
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

    const trimmedName = name.trim();
    const isDirty = trimmedName !== organization.name;
    const disabled = pending || !canManage || trimmedName.length === 0 || !isDirty;

    return (
        <form
            className="gh-settings-stack"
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
                            body: JSON.stringify({ name: trimmedName }),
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
            {!canManage
                ? <Banner variant="info" title="当前角色仅支持查看组织设置，无法修改"/>
                : null}

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <GearIcon size={16}/>
                        <span>基本信息</span>
                    </span>
                    {isDirty
                        ? <Label variant="attention">有未保存的更改</Label>
                        : null}
                </div>
                <div className="gh-box-body">
                    <FormControl disabled={!canManage || pending}>
                        <FormControl.Label>组织名称</FormControl.Label>
                        <TextInput
                            block
                            value={name}
                            maxLength={100}
                            placeholder="例如 PCL Community"
                            onChange={(event) => setName(event.target.value)}
                        />
                        <FormControl.Caption>
                            展示在后台顶部切换器与组织页面标题中（最多 100 字）。
                        </FormControl.Caption>
                    </FormControl>

                    <div className="gh-dialog-summary">
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">组织标识（slug）</span>
                            <span
                                className="gh-dialog-kv-value"
                                style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                            >
                                <code className="gh-code">{organization.slug}</code>
                                <IconButton
                                    aria-label="复制组织 slug"
                                    title="复制 slug"
                                    icon={CopyIcon}
                                    size="small"
                                    variant="invisible"
                                    onClick={async () => {
                                        if (await copyText(organization.slug)) {
                                            showFlash("slug 已复制", "success");
                                        } else {
                                            showFlash("复制失败，请允许剪贴板权限后重试", "danger");
                                        }
                                    }}
                                />
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">权限策略版本</span>
                            <span className="gh-dialog-kv-value">
                                <code className="gh-code">v{organization.policyVersion}</code>
                            </span>
                        </div>
                    </div>
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        组织标识（slug）用于公开接口前缀 <code
                        className="gh-code">/v3/{organization.slug}/…</code>，创建后不可修改。
                    </Text>
                </div>
                {canManage
                    ? (
                        <div className="gh-box-footer">
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                保存后立即生效并写入组织审计日志。
                            </Text>
                            <Button
                                type="submit"
                                variant="primary"
                                size="small"
                                disabled={disabled}
                                loading={pending}
                            >
                                保存设置
                            </Button>
                        </div>
                    )
                    : null}
            </section>
        </form>
    );
}
