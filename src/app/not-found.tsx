import Link from "next/link";

import { Button } from "@/components/ui/button";

export default function NotFoundPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="text-muted-foreground font-mono text-sm">404</p>
      <h1 className="text-2xl font-semibold">页面不存在</h1>
      <p className="text-muted-foreground max-w-md text-sm">
        资源可能已被删除，或者你没有访问权限。
      </p>
      <Button asChild variant="outline">
        <Link href="/admin">返回后台</Link>
      </Button>
    </main>
  );
}
