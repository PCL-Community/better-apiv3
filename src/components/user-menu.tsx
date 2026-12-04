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

    return (
        <ActionMenu>
            <ActionMenu.Button aria-label="用户菜单" className="admin-user-menu">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          {user.image
              ? (
                  <Avatar src={user.image} alt="" size={24}/>
              )
              : (
                  <span
                      style={{
                          width: 24,
                          height: 24,
                          borderRadius: "50%",
                          background: "var(--bgColor-neutral-muted)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize: 11,
                          fontWeight: 600,
                      }}
                  >
              {user.name.slice(0, 1).toUpperCase()}
            </span>
              )}
            <span className="admin-user-name">{user.name}</span>
        </span>
            </ActionMenu.Button>
            <ActionMenu.Overlay>
                <ActionList style={{ minWidth: 240 }}>
                    <ActionList.Item disabled>{user.email}</ActionList.Item>
                    <ActionList.Divider/>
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
