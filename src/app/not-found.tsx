import { Heading, Link, Text } from "@primer/react";

export default function NotFoundPage() {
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
                    404
                </Text>
                <Heading as="h1" variant="large">
                    页面不存在
                </Heading>
                <Text style={{ color: "var(--fgColor-muted)" }}>
                    资源可能已被删除，或者你没有访问权限。
                </Text>
                <Link href="/admin">返回后台</Link>
            </div>
        </main>
    );
}
