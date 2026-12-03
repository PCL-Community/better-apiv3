"use client";

import { LogOutIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { authClient } from "@/infrastructure/auth/client";

export function SignOutButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={pending}
      onClick={async () => {
        setPending(true);
        try {
          const { error } = await authClient.signOut();
          if (error) {
            toast.error(error.message ?? "退出登录失败");
            return;
          }
          router.push("/login");
          router.refresh();
        } catch {
          toast.error("退出登录失败");
        } finally {
          setPending(false);
        }
      }}
    >
      <LogOutIcon />
      退出登录
    </Button>
  );
}
