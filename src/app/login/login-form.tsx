"use client";

import { authClient } from "@/infrastructure/auth/client";
import { MarkGithubIcon } from "@primer/octicons-react";
import { Banner, Button } from "@primer/react";
import { useState } from "react";

export function LoginForm() {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    return (
        <div style={{ display: "grid", gap: 12 }}>
            {error
                ? <Banner variant="critical" title={error} onDismiss={() => setError(null)}/>
                : null}
            <Button
                type="button"
                variant="primary"
                size="medium"
                block
                leadingVisual={MarkGithubIcon}
                loading={pending}
                onClick={async () => {
                    setPending(true);
                    setError(null);
                    try {
                        const { error: authError } = await authClient.signIn.social({
                            provider: "github",
                            callbackURL: "/admin",
                            errorCallbackURL: "/login",
                        });
                        if (authError) {
                            setError(authError.message ?? "GitHub 登录失败");
                        }
                    } catch {
                        setError("GitHub 登录失败，请稍后重试");
                    } finally {
                        setPending(false);
                    }
                }}
            >
                {pending
                    ? "正在跳转…"
                    : "使用 GitHub 登录"}
            </Button>
        </div>
    );
}
