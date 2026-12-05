import { StopIcon } from "@primer/octicons-react";
import { Heading, LinkButton, Text } from "@primer/react";

export default function NotFoundPage() {
    return (
        <main className="gh-status-shell">
            <div className="gh-status-card">
                <span className="gh-status-icon" aria-hidden="true">
                    <StopIcon size={22}/>
                </span>
                <code className="gh-code">404</code>
                <Heading as="h1" variant="medium">
                    页面不存在
                </Heading>
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    资源可能已被删除，或者你没有访问权限。
                </Text>
                <div style={{ marginTop: 4 }}>
                    <LinkButton href="/admin" variant="primary">
                        返回后台
                    </LinkButton>
                </div>
            </div>
        </main>
    );
}
