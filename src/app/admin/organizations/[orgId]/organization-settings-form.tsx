"use client";

import { Loader2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/lib/api";
import type { OrganizationDto } from "@/modules/organizations/schemas";

export function OrganizationSettingsForm({ organization }: { organization: OrganizationDto }) {
  const router = useRouter();
  const [name, setName] = useState(organization.name);
  const [pending, setPending] = useState(false);

  const trimmed = name.trim();
  const disabled = pending || trimmed.length === 0 || trimmed === organization.name;

  return (
    <form
      className="flex flex-col gap-3 sm:flex-row sm:items-end"
      onSubmit={async (event) => {
        event.preventDefault();
        if (disabled) {
          return;
        }

        setPending(true);
        try {
          await apiFetch<OrganizationDto>(`/api/v3/organizations/${organization.id}`, {
            method: "PATCH",
            body: JSON.stringify({ name: trimmed }),
          });
          toast.success("组织名称已更新");
          router.refresh();
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "更新失败");
        } finally {
          setPending(false);
        }
      }}
    >
      <div className="grid flex-1 gap-2">
        <Label htmlFor="organization-name">展示名称</Label>
        <Input
          id="organization-name"
          value={name}
          maxLength={100}
          onChange={(event) => setName(event.target.value)}
          disabled={pending}
        />
      </div>
      <Button type="submit" disabled={disabled}>
        {pending ? <Loader2Icon className="animate-spin" /> : null}
        保存
      </Button>
    </form>
  );
}
