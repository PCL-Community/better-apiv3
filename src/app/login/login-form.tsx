"use client";

import { Loader2Icon, LogInIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { authClient } from "@/infrastructure/auth/client";

export function LoginForm() {
  const [pending, setPending] = useState(false);

  return (
    <Button
      type="button"
      size="lg"
      className="w-full"
      disabled={pending}
      onClick={async () => {
        setPending(true);
        try {
          const { error } = await authClient.signIn.social({
            provider: "github",
            callbackURL: "/admin",
            errorCallbackURL: "/login",
          });
          if (error) {
            toast.error(error.message ?? "GitHub 登录失败");
          }
        } catch {
          toast.error("GitHub 登录失败，请稍后重试");
        } finally {
          setPending(false);
        }
      }}
    >
      {pending ? <Loader2Icon className="animate-spin" /> : <LogInIcon />}
      {pending ? "正在跳转…" : "使用 GitHub 登录"}
    </Button>
  );
}
