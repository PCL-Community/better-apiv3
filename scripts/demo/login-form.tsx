import { LinkButton } from "@primer/react";
import { getLocale } from "next-intl/server";

export async function LoginForm() {
    const locale = await getLocale();
    return (
        <LinkButton
            href="/preview"
            variant="primary"
        >
            {locale === "zh-CN" ? "使用本机演示账号登录" : "Sign in to the local demo"}
        </LinkButton>
    );
}
