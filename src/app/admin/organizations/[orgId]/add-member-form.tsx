"use client";

import { Loader2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiFetch } from "@/lib/api";
import { ORG_ROLE_LABELS, orgRoleValues, type OrgRole } from "@/modules/access/roles";

export function AddMemberForm({ organizationId }: { organizationId: string }) {
  const router = useRouter();
  const [githubId, setGithubId] = useState("");
  const [role, setRole] = useState<OrgRole>("viewer");
  const [pending, setPending] = useState(false);

  const valid = /^\d+$/.test(githubId.trim());

  return (
    <form
      className="bg-card flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-end"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!valid || pending) {
          return;
        }

        setPending(true);
        try {
          await apiFetch(`/api/v3/organizations/${organizationId}/members`, {
            method: "POST",
            body: JSON.stringify({ githubId: githubId.trim(), role }),
          });
          toast.success("成员已添加");
          setGithubId("");
          router.refresh();
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "添加成员失败");
        } finally {
          setPending(false);
        }
      }}
    >
      <div className="grid flex-1 gap-2">
        <Label htmlFor="member-github-id">GitHub 数字 ID</Label>
        <Input
          id="member-github-id"
          inputMode="numeric"
          placeholder="例如 116699482"
          value={githubId}
          onChange={(event) => setGithubId(event.target.value)}
          disabled={pending}
        />
      </div>
      <div className="grid w-full gap-2 sm:w-40">
        <Label>角色</Label>
        <Select value={role} onValueChange={(value) => setRole(value as OrgRole)}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {orgRoleValues.map((value) => (
              <SelectItem key={value} value={value}>
                {ORG_ROLE_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Button type="submit" disabled={!valid || pending}>
        {pending ? <Loader2Icon className="animate-spin" /> : null}
        添加成员
      </Button>
    </form>
  );
}
