"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="text-muted-foreground font-mono text-sm">{error.digest ?? "ERROR"}</p>
      <h1 className="text-2xl font-semibold">页面加载失败</h1>
      <p className="text-muted-foreground max-w-md text-sm">
        请求没有完成。可以重试，或者返回后台首页。
      </p>
      <div className="flex gap-2">
        <Button type="button" onClick={reset}>
          重试
        </Button>
        <Button type="button" variant="outline" onClick={() => router.push("/admin")}>
          返回后台
        </Button>
      </div>
    </main>
  );
}
