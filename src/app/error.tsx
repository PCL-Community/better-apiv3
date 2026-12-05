"use client";

import { AlertIcon, SyncIcon } from "@primer/octicons-react";
import { Button, Heading, Text } from "@primer/react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

export default function GlobalError(
    {
        error,
        reset,
    }: {
        error: Error & { digest?: string };
        reset: () => void;
    },
) {
    const router = useRouter();

    useEffect(() => {
        console.error(error);
    }, [error]);

    return (
        <main className="gh-status-shell">
            <div className="gh-status-card">
                <span className="gh-status-icon" aria-hidden="true">
                    <AlertIcon size={22}/>
                </span>
                <code className="gh-code">{error.digest ?? "ERROR"}</code>
                <Heading as="h1" variant="medium">
                    页面加载失败
                </Heading>
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    请求没有完成。可以重试，或者返回后台首页。
                </Text>
                <div style={{ display: "flex", gap: 8, justifyContent: "center", marginTop: 4 }}>
                    <Button variant="primary" leadingVisual={SyncIcon} onClick={reset}>
                        重试
                    </Button>
                    <Button onClick={() => router.push("/admin")}>返回后台</Button>
                </div>
            </div>
        </main>
    );
}
