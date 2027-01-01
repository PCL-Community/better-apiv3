import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { ROLE_BADGE_TONES, ROLE_ICONS, RoleBadge } from "@/components/page";
import { accessQuery, type Role } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { useLocale, useTranslations } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import { SearchIcon } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";

type Member = {
    identity_id: string;
    login: string;
    display_name: string;
    email: string | null;
    avatar: string | null;
    explicit_role: Role | null;
    role: Role | null;
    grants: Role[];
    disabled: boolean;
    created_at: string;
    disabled_at: string | null;
    last_verified_at: string | null;
};

const ROLES: Role[] = ["viewer", "editor", "maintainer", "owner"];

export function OrgMembersPage() {
    const { orgId = "" } = useParams();
    const t = useTranslations("Members");
    const tRoles = useTranslations("Roles");
    const locale = useLocale();
    const { data, isPending } = useQuery(accessQuery(orgId));
    const [query, setQuery] = useState("");
    const [role, setRole] = useState("all");
    const [status, setStatus] = useState("all");

    const roleItems: Record<string, string> = {
        all: t("allRoles"),
        ...Object.fromEntries(ROLES.map((value) => [value, tRoles(value)])),
    };
    const statusItems: Record<string, string> = {
        all: t("allStatuses"),
        active: t("statusActive"),
        disabled: t("statusDisabled"),
    };

    if (isPending || !data) {
        return <Skeleton className="h-40 w-full" />;
    }

    const { members } = data as unknown as { members: Member[] };
    const search = query.trim().toLowerCase();
    const filtered = members.filter((member) => {
        if (
            search
            && !member.display_name.toLowerCase().includes(search)
            && !member.login.toLowerCase().includes(search)
            && !(member.email ?? "").toLowerCase().includes(search)
        ) {
            return false;
        }
        if (role !== "all" && member.role !== role) {
            return false;
        }
        if (status === "active" && member.disabled) {
            return false;
        }
        if (status === "disabled" && !member.disabled) {
            return false;
        }
        return true;
    });
    const filteredActive = query !== "" || role !== "all" || status !== "all";

    return (
        <div className="space-y-4">
            <h1 className="border-b pb-4 text-xl font-semibold tracking-tight">{t("title")}</h1>

            <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-64 max-w-full">
                    <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("searchPlaceholder")}
                        aria-label={t("searchAriaLabel")}
                        className="pl-8"
                    />
                </div>
                <Select
                    items={roleItems}
                    value={role}
                    onValueChange={(value) => {
                        if (typeof value === "string") {
                            setRole(value);
                        }
                    }}
                >
                    <SelectTrigger
                        aria-label={t("filterRoleAriaLabel")}
                        className="w-32"
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent
                        alignItemWithTrigger={false}
                        className="min-w-0"
                    >
                        <SelectItem value="all">{t("allRoles")}</SelectItem>
                        {ROLES.map((value) => (
                            <SelectItem
                                key={value}
                                value={value}
                            >
                                {tRoles(value)}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Select
                    items={statusItems}
                    value={status}
                    onValueChange={(value) => {
                        if (typeof value === "string") {
                            setStatus(value);
                        }
                    }}
                >
                    <SelectTrigger
                        aria-label={t("filterStatusAriaLabel")}
                        className="w-32"
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent
                        alignItemWithTrigger={false}
                        className="min-w-0"
                    >
                        <SelectItem value="all">{t("allStatuses")}</SelectItem>
                        <SelectItem value="active">{t("statusActive")}</SelectItem>
                        <SelectItem value="disabled">{t("statusDisabled")}</SelectItem>
                    </SelectContent>
                </Select>
                <Button
                    variant="ghost"
                    onClick={() => {
                        setQuery("");
                        setRole("all");
                        setStatus("all");
                    }}
                    disabled={!filteredActive}
                >
                    {t("clearFilters")}
                </Button>
            </div>

            {filtered.length === 0 ? (
                <Empty className="border">
                    <EmptyHeader>
                        <EmptyTitle>
                            {members.length === 0 ? t("emptyTitle") : t("emptyFilteredTitle")}
                        </EmptyTitle>
                        <EmptyDescription>
                            {members.length === 0 ? t("emptyDesc") : t("emptyFilteredDesc")}
                        </EmptyDescription>
                    </EmptyHeader>
                </Empty>
            ) : (
                <div className="overflow-hidden rounded-lg border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>{t("colMember")}</TableHead>
                                <TableHead>{t("colExplicitRole")}</TableHead>
                                <TableHead>{t("colGithubGrants")}</TableHead>
                                <TableHead>{t("colEffectiveRole")}</TableHead>
                                <TableHead>{t("colStatus")}</TableHead>
                                <TableHead>{t("colLastVerified")}</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {filtered.map((member) => (
                                <TableRow key={member.identity_id}>
                                    <TableCell>
                                        <div className="flex items-center gap-2.5">
                                            <Avatar className="size-7">
                                                {member.avatar ? (
                                                    <AvatarImage
                                                        src={member.avatar}
                                                        alt=""
                                                    />
                                                ) : null}
                                                <AvatarFallback>
                                                    {member.display_name.slice(0, 1).toUpperCase()}
                                                </AvatarFallback>
                                            </Avatar>
                                            <div className="min-w-0">
                                                <div className="truncate text-sm font-medium">
                                                    {member.display_name}
                                                </div>
                                                <div className="truncate text-xs text-muted-foreground">
                                                    {member.email ?? `@${member.login}`}
                                                </div>
                                            </div>
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        {member.explicit_role ? (
                                            <RoleBadge role={member.explicit_role} />
                                        ) : (
                                            <span className="text-sm text-muted-foreground">
                                                {t("unset")}
                                            </span>
                                        )}
                                    </TableCell>
                                    <TableCell>
                                        {member.grants.length === 0 ? (
                                            <span className="text-sm text-muted-foreground">—</span>
                                        ) : (
                                            <div className="flex flex-wrap gap-1.5">
                                                {member.grants.map((grant) => {
                                                    const Icon = ROLE_ICONS[grant];
                                                    return (
                                                        <Badge
                                                            key={grant}
                                                            variant="outline"
                                                            className={ROLE_BADGE_TONES[grant]}
                                                        >
                                                            <Icon />
                                                            {tRoles(grant)}
                                                        </Badge>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </TableCell>
                                    <TableCell>
                                        <RoleBadge role={member.role} />
                                    </TableCell>
                                    <TableCell>
                                        <Badge
                                            variant="outline"
                                            className={
                                                member.disabled
                                                    ? "border-destructive/40 text-destructive"
                                                    : "border-primary/50 text-link"
                                            }
                                        >
                                            {member.disabled
                                                ? t("statusDisabled")
                                                : t("statusActive")}
                                        </Badge>
                                    </TableCell>
                                    <TableCell className="text-sm text-muted-foreground">
                                        {formatDateTime(member.last_verified_at, locale)}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>
            )}
        </div>
    );
}
