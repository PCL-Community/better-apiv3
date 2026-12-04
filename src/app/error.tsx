"use client";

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
        <main
            style={{
                minHeight: "100vh",
                display: "grid",
                placeItems: "center",
                padding: 24,
                textAlign: "center",
            }}
        >
            <div style={{ display: "grid", gap: 12, maxWidth: 460 }}>
                <Text style={{
                    color: "var(--fgColor-muted)",
                    fontFamily: "var(--fontStack-monospace)",
                }}>
                    {error.digest ?? "ERROR"}
                </Text>
                <Heading as="h1" variant="large">
                    页面加载失败
                </Heading>
                <Text style={{ color: "var(--fgColor-muted)" }}>
                    请求没有完成。可以重试，或者返回后台首页。
                </Text>
                <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>
                    <Button onClick={reset}>重试</Button>
                    <Button onClick={() => router.push("/admin")}>返回后台</Button>
                </div>
            </div>
        </main>
    );
}
