"use client";

import { useFlash } from "@/components/admin/flash";
import { authClient } from "@/infrastructure/auth/client";
import { BookIcon, SignOutIcon } from "@primer/octicons-react";
import { ActionList, ActionMenu, Avatar } from "@primer/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function UserMenu(
    {
        user,
    }: {
        user: { name: string; email: string; image?: string | null };
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [pending, setPending] = useState(false);

    async function signOut() {
        if (pending) {
            return;
        }
        setPending(true);
        try {
            const { error } = await authClient.signOut();
            if (error) {
                showFlash(error.message ?? "退出登录失败", "danger");
                return;
            }
            router.push("/login");
            router.refresh();
        } catch {
            showFlash("退出登录失败，请稍后重试", "danger");
        } finally {
            setPending(false);
        }
    }

    const avatar = user.image
        ? <Avatar src={user.image} alt="" size={20}/>
        : (
            <span
                className="gh-avatar-fallback"
                style={{ width: 20, height: 20, fontSize: 11 }}
            >
                {user.name.slice(0, 1).toUpperCase()}
            </span>
        );

    return (
        <ActionMenu>
            <ActionMenu.Button
                aria-label="用户菜单"
                className="admin-user-menu"
                variant="invisible"
                leadingVisual={avatar}
            >
                <span className="admin-user-name">{user.name}</span>
            </ActionMenu.Button>
            <ActionMenu.Overlay align="end">
                <div className="gh-user-menu-header">
                    <span className="gh-user-menu-name">{user.name}</span>
                    <span className="gh-user-menu-email">{user.email}</span>
                </div>
                <ActionList style={{ minWidth: 220 }}>
                    <ActionList.LinkItem href="/admin/docs" target="_blank" rel="noreferrer">
                        <ActionList.LeadingVisual>
                            <BookIcon/>
                        </ActionList.LeadingVisual>
                        API 文档
                    </ActionList.LinkItem>
                    <ActionList.Divider/>
                    <ActionList.Item
                        variant="danger"
                        disabled={pending}
                        onSelect={() => {
                            void signOut();
                        }}
                    >
                        <ActionList.LeadingVisual>
                            <SignOutIcon/>
                        </ActionList.LeadingVisual>
                        退出登录
                    </ActionList.Item>
                </ActionList>
            </ActionMenu.Overlay>
        </ActionMenu>
    );
}
