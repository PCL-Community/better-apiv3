import Link from "next/link";

import { SignOutButton } from "@/components/sign-out-button";
import { requireServerSession } from "@/infrastructure/auth/server";

export const dynamic = "force-dynamic";

export default async function AdminLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = await requireServerSession();

  return (
    <div className="bg-muted/20 min-h-screen">
      <header className="bg-background border-b">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-4 px-6">
          <div className="flex items-center gap-6">
            <Link href="/admin" className="text-sm font-semibold tracking-tight">
              better-apiv3
            </Link>
            <nav className="text-muted-foreground flex items-center gap-4 text-sm">
              <Link href="/admin" className="hover:text-foreground transition-colors">
                组织
              </Link>
              <a
                href="/admin/docs"
                target="_blank"
                rel="noreferrer"
                className="hover:text-foreground transition-colors"
              >
                API 文档
              </a>
            </nav>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden text-right text-xs sm:block">
              <div className="text-foreground font-medium">{session.user.name}</div>
              <div className="text-muted-foreground">{session.user.email}</div>
            </div>
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl px-6 py-8">{children}</main>
    </div>
  );
}
