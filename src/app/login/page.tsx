import { getServerSession } from "@/infrastructure/auth/server";
import { ShieldCheckIcon } from "@primer/octicons-react";
import { Banner, Heading, Text } from "@primer/react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "登录",
};

const errorMessages: Record<string, string> = {
    LOGIN_NOT_ELIGIBLE: "当前 GitHub 账号没有访问权限。",
    GITHUB_ACCOUNT_REQUIRED: "请使用 GitHub 登录。",
    GITHUB_TOKEN_INVALID: "GitHub 授权已失效，请重新登录。",
    GITHUB_ORG_ACCESS_RESTRICTED: "GitHub 组织尚未批准该 OAuth App，请联系组织管理员。",
    GITHUB_TEAM_ACCESS_RESTRICTED:
        "无法读取 Team 成员信息，请确认 OAuth App 已被组织批准并具有 read:org 权限。",
    GITHUB_UNAVAILABLE: "GitHub 暂时不可用，请稍后重试。",
    GITHUB_RATE_LIMITED: "GitHub 请求过于频繁，请稍后重试。",
    SERVICE_UNAVAILABLE: "服务暂时不可用，请稍后重试。",
    account_not_linked: "该 GitHub 邮箱已绑定其他账号，请联系管理员。",
    state_not_found: "登录请求已过期，请重新发起登录。",
    state_mismatch: "登录请求状态不匹配，请重新发起登录。",
    invalid_callback_request: "登录回调无效，请重新发起登录。",
    no_code: "GitHub 没有返回授权码，请重试。",
    access_denied: "你取消了 GitHub 授权。",
    unable_to_create_session: "无法创建登录会话，请稍后重试。",
    signup_disabled: "当前账号不允许创建新用户，请联系管理员。",
};

export default async function LoginPage({
                                            searchParams,
                                        }: {
    searchParams: Promise<{ error?: string; error_description?: string }>;
}) {
    const session = await getServerSession();
    if (session) {
        redirect("/admin");
    }

    const params = await searchParams;
    const message = params.error
        ? (
            errorMessages[params.error] ?? "登录失败，请稍后重试。"
        )
        : null;

    return (
        <main
            style={{
                minHeight: "100vh",
                display: "grid",
                placeItems: "center",
                padding: 24,
                background: "var(--bgColor-inset)",
            }}
        >
            <div
                style={{
                    width: "100%",
                    maxWidth: 440,
                    display: "grid",
                    gap: 20,
                    padding: 24,
                    border: "1px solid var(--borderColor-default)",
                    borderRadius: "var(--borderRadius-large)",
                    background: "var(--bgColor-default)",
                }}
            >
                <div style={{ display: "grid", gap: 8 }}>
          <span
              style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 40,
                  height: 40,
                  borderRadius: 10,
                  background: "var(--bgColor-accent-emphasis)",
                  color: "var(--fgColor-onEmphasis)",
              }}
          >
            <ShieldCheckIcon size={22}/>
          </span>
                    <Heading as="h1" variant="large">
                        better-apiv3
                    </Heading>
                    <Text style={{ color: "var(--fgColor-muted)" }}>
                        多组织项目清单管理平台。使用 GitHub 账号登录。
                    </Text>
                </div>

                {message
                    ? <Banner variant="critical" title="无法登录" description={message}/>
                    : null}

                <LoginForm/>

                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    仅限被授权的 GitHub 账号。登录资格由数字 ID 白名单、GitHub 组织或 Team
                    规则决定，未授权账号不会获得后台会话。
                </Text>
            </div>
        </main>
    );
}
