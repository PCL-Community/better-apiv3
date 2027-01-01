import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { toast } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RoleBadge } from "@/components/page";
import { ApiClientError, confirmAction } from "@/lib/api";
import { accessQuery, organizationQuery, type Role } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { useLocale, useTranslations } from "@/lib/i18n";
import { queryClient } from "@/lib/query";
import { useQuery } from "@tanstack/react-query";
import { CircleAlertIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";

type RuleKind = "github_user" | "github_org" | "github_team";
type RuleTarget = { user: number } | { organization: string } | { team: [string, string] };

type Rule = {
    id: string;
    created_at: string;
    role: Role | null;
    target: RuleTarget;
};

const ROLES: Role[] = ["viewer", "editor", "maintainer", "owner"];

const KIND_LABELS: Record<RuleKind, string> = {
    github_user: "kindGithubUser",
    github_org: "kindGithubOrg",
    github_team: "kindGithubTeam",
};

function ruleKind(rule: Rule): RuleKind {
    if ("user" in rule.target) {
        return "github_user";
    }
    return "team" in rule.target ? "github_team" : "github_org";
}

function ruleTarget(rule: Rule): string {
    if ("user" in rule.target) {
        return String(rule.target.user);
    }
    if ("team" in rule.target) {
        return `${rule.target.team[0]}/${rule.target.team[1]}`;
    }
    return rule.target.organization;
}

function parseGithubId(value: string): number {
    if (!/^[1-9]\d*$/.test(value.trim()) || !Number.isSafeInteger(Number(value))) {
        throw new ApiClientError(400, "VALIDATION_ERROR", "Invalid GitHub ID");
    }
    return Number(value);
}

export function OrgAccessRulesPage() {
    const { orgId = "" } = useParams();
    const t = useTranslations("AccessRules");
    const tRoles = useTranslations("Roles");
    const tCommon = useTranslations("Common");
    const locale = useLocale();
    const { data: org } = useQuery(organizationQuery(orgId));
    const { data: access, isPending } = useQuery(accessQuery(orgId));

    const [query, setQuery] = useState("");
    const [kindFilter, setKindFilter] = useState<"all" | RuleKind>("all");
    const [createOpen, setCreateOpen] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState<Rule | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [kind, setKind] = useState<RuleKind>("github_user");
    const [userId, setUserId] = useState("");
    const [orgSlug, setOrgSlug] = useState("");
    const [teamSlug, setTeamSlug] = useState("");
    const [role, setRole] = useState<Role>("viewer");

    if (isPending || !access) {
        return <Skeleton className="h-40 w-full" />;
    }

    const rules = (access as unknown as { rules?: Rule[] }).rules ?? [];
    const canManage = org?.role === "owner";
    const search = query.trim().toLowerCase();
    const filtered = rules.filter((rule) => {
        if (kindFilter !== "all" && ruleKind(rule) !== kindFilter) {
            return false;
        }
        return !search || ruleTarget(rule).toLowerCase().includes(search);
    });
    const filteredActive = query !== "" || kindFilter !== "all";

    const targetValid =
        kind === "github_user"
            ? /^\d+$/.test(userId.trim())
            : kind === "github_org"
              ? orgSlug.trim().length > 0
              : orgSlug.trim().length > 0 && teamSlug.trim().length > 0;

    function resetCreate() {
        setKind("github_user");
        setUserId("");
        setOrgSlug("");
        setTeamSlug("");
        setRole("viewer");
        setError(null);
    }

    async function refresh() {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["access", orgId] }),
            queryClient.invalidateQueries({ queryKey: ["organization", orgId] }),
            queryClient.invalidateQueries({ queryKey: ["audit", orgId] }),
            queryClient.invalidateQueries({ queryKey: ["account"] }),
        ]);
    }

    async function createRule() {
        if (!targetValid || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const target: RuleTarget =
                kind === "github_user"
                    ? { user: parseGithubId(userId) }
                    : kind === "github_org"
                      ? { organization: orgSlug.trim() }
                      : { team: [orgSlug.trim(), teamSlug.trim()] };
            const label =
                "user" in target
                    ? String(target.user)
                    : "team" in target
                      ? target.team.join("/")
                      : target.organization;
            await confirmAction(
                `/control/organizations/${orgId}/access`,
                {
                    edit: { kind: "add_rule", target, role },
                    policy_version: (access as unknown as { policy_version: number })
                        .policy_version,
                },
                {
                    action: "rules",
                    labels: org ? [org.name, label] : [label],
                },
            );
            setCreateOpen(false);
            resetCreate();
            toast.add({ title: t("createdFlash"), type: "success" });
            await refresh();
        } catch (caught) {
            setError(caught instanceof ApiClientError ? caught.message : t("createFailed"));
        } finally {
            setPending(false);
        }
    }

    async function deleteRule() {
        if (!deleteTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await confirmAction(
                `/control/organizations/${orgId}/access`,
                {
                    edit: { kind: "delete_rule", id: deleteTarget.id },
                    policy_version: (access as unknown as { policy_version: number })
                        .policy_version,
                },
                {
                    action: "rules",
                    labels: org ? [org.name, ruleTarget(deleteTarget)] : [ruleTarget(deleteTarget)],
                },
            );
            setDeleteTarget(null);
            toast.add({ title: t("deletedFlash"), type: "success" });
            await refresh();
        } catch (caught) {
            setError(caught instanceof ApiClientError ? caught.message : t("deleteFailed"));
        } finally {
            setPending(false);
        }
    }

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
                    items={{
                        all: t("allKinds"),
                        github_user: t("kindGithubUser"),
                        github_org: t("kindGithubOrg"),
                        github_team: t("kindGithubTeam"),
                    }}
                    value={kindFilter}
                    onValueChange={(value) => {
                        if (typeof value === "string") {
                            setKindFilter(value as "all" | RuleKind);
                        }
                    }}
                >
                    <SelectTrigger
                        aria-label={t("filterKindAriaLabel")}
                        className="w-36"
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent
                        alignItemWithTrigger={false}
                        className="min-w-0"
                    >
                        <SelectItem value="all">{t("allKinds")}</SelectItem>
                        <SelectItem value="github_user">{t("kindGithubUser")}</SelectItem>
                        <SelectItem value="github_org">{t("kindGithubOrg")}</SelectItem>
                        <SelectItem value="github_team">{t("kindGithubTeam")}</SelectItem>
                    </SelectContent>
                </Select>
                <Button
                    variant="ghost"
                    disabled={!filteredActive}
                    onClick={() => {
                        setQuery("");
                        setKindFilter("all");
                    }}
                >
                    {t("clearFilters")}
                </Button>
                {canManage ? (
                    <Button
                        className="ml-auto"
                        onClick={() => {
                            setError(null);
                            setCreateOpen(true);
                        }}
                    >
                        <PlusIcon />
                        {t("newRule")}
                    </Button>
                ) : null}
            </div>

            {filtered.length === 0 ? (
                <Empty className="border">
                    <EmptyHeader>
                        <EmptyTitle>
                            {rules.length === 0 ? t("emptyTitle") : t("emptyFilteredTitle")}
                        </EmptyTitle>
                        <EmptyDescription>
                            {rules.length === 0 ? t("emptyDesc") : t("emptyFilteredDesc")}
                        </EmptyDescription>
                    </EmptyHeader>
                </Empty>
            ) : (
                <div className="overflow-hidden rounded-lg border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>{t("colKind")}</TableHead>
                                <TableHead>{t("colTarget")}</TableHead>
                                <TableHead>{t("colRole")}</TableHead>
                                <TableHead>{t("colCreatedAt")}</TableHead>
                                {canManage ? <TableHead className="w-12" /> : null}
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {filtered.map((rule) => (
                                <TableRow key={rule.id}>
                                    <TableCell>
                                        <Badge variant="outline">
                                            {t(KIND_LABELS[ruleKind(rule)])}
                                        </Badge>
                                    </TableCell>
                                    <TableCell>
                                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                                            {ruleTarget(rule)}
                                        </code>
                                    </TableCell>
                                    <TableCell>
                                        <RoleBadge role={rule.role} />
                                    </TableCell>
                                    <TableCell className="text-sm text-muted-foreground">
                                        {formatDateTime(rule.created_at, locale)}
                                    </TableCell>
                                    {canManage ? (
                                        <TableCell className="text-right">
                                            <Button
                                                variant="destructive"
                                                size="icon-sm"
                                                aria-label={t("deleteAriaLabel")}
                                                title={t("deleteAriaLabel")}
                                                onClick={() => {
                                                    setError(null);
                                                    setDeleteTarget(rule);
                                                }}
                                            >
                                                <Trash2Icon />
                                            </Button>
                                        </TableCell>
                                    ) : null}
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>
            )}

            <Dialog
                open={createOpen}
                onOpenChange={(open) => {
                    if (!open && !pending) {
                        setCreateOpen(false);
                        resetCreate();
                    }
                }}
            >
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{t("createTitle")}</DialogTitle>
                        <DialogDescription>{t("createSubtitle")}</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4">
                        {error ? (
                            <Alert variant="destructive">
                                <CircleAlertIcon />
                                <AlertTitle>{t("createFailed")}</AlertTitle>
                                <AlertDescription>{error}</AlertDescription>
                            </Alert>
                        ) : null}
                        <div className="space-y-2">
                            <Label>{t("matchKindLabel")}</Label>
                            <Tabs
                                value={kind}
                                onValueChange={(value) => {
                                    if (typeof value === "string") {
                                        setKind(value as RuleKind);
                                    }
                                }}
                            >
                                <TabsList className="grid w-full grid-cols-3">
                                    <TabsTrigger value="github_user">
                                        {t("kindGithubUser")}
                                    </TabsTrigger>
                                    <TabsTrigger value="github_org">
                                        {t("kindGithubOrg")}
                                    </TabsTrigger>
                                    <TabsTrigger value="github_team">
                                        {t("kindGithubTeam")}
                                    </TabsTrigger>
                                </TabsList>
                            </Tabs>
                            <p className="text-xs text-muted-foreground">
                                {kind === "github_team"
                                    ? t("kindTeamCaption")
                                    : kind === "github_org"
                                      ? t("kindOrgCaption")
                                      : t("kindUserCaption")}
                            </p>
                        </div>

                        {kind === "github_user" ? (
                            <div className="space-y-2">
                                <Label htmlFor="rule-github-id">{t("githubIdLabel")}</Label>
                                <Input
                                    id="rule-github-id"
                                    inputMode="numeric"
                                    placeholder={t("githubIdPlaceholder")}
                                    value={userId}
                                    disabled={pending}
                                    onChange={(event) => setUserId(event.target.value)}
                                />
                                <p className="text-xs text-muted-foreground">
                                    {t("githubIdCaption")}
                                </p>
                            </div>
                        ) : kind === "github_org" ? (
                            <div className="space-y-2">
                                <Label htmlFor="rule-org-slug">{t("orgSlugLabel")}</Label>
                                <Input
                                    id="rule-org-slug"
                                    placeholder="acme"
                                    value={orgSlug}
                                    disabled={pending}
                                    onChange={(event) => setOrgSlug(event.target.value)}
                                />
                                <p className="text-xs text-muted-foreground">
                                    {t("orgSlugCaptionExample").replace(/<\/?code>/g, "")}
                                </p>
                            </div>
                        ) : (
                            <div className="grid gap-4 sm:grid-cols-2">
                                <div className="space-y-2">
                                    <Label htmlFor="rule-org-slug">{t("orgSlugLabel")}</Label>
                                    <Input
                                        id="rule-org-slug"
                                        placeholder="acme"
                                        value={orgSlug}
                                        disabled={pending}
                                        onChange={(event) => setOrgSlug(event.target.value)}
                                    />
                                    <p className="text-xs text-muted-foreground">
                                        {t("orgSlugCaptionTeam")}
                                    </p>
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="rule-team-slug">{t("teamSlugLabel")}</Label>
                                    <Input
                                        id="rule-team-slug"
                                        placeholder="release"
                                        value={teamSlug}
                                        disabled={pending}
                                        onChange={(event) => setTeamSlug(event.target.value)}
                                    />
                                    <p className="text-xs text-muted-foreground">
                                        {t("teamSlugCaption")}
                                    </p>
                                </div>
                            </div>
                        )}

                        <div className="space-y-2">
                            <Label>{t("colRole")}</Label>
                            <Select
                                items={Object.fromEntries(
                                    ROLES.map((value) => [value, tRoles(value)]),
                                )}
                                value={role}
                                onValueChange={(value) => {
                                    if (typeof value === "string") {
                                        setRole(value as Role);
                                    }
                                }}
                            >
                                <SelectTrigger
                                    disabled={pending}
                                    className="h-auto w-full py-2 text-left data-[size=default]:h-auto"
                                >
                                    <span className="flex flex-col items-start gap-0.5 whitespace-normal">
                                        <span>{tRoles(role)}</span>
                                        <span className="text-xs font-normal text-muted-foreground">
                                            {tRoles(`${role}Description`)}
                                        </span>
                                    </span>
                                </SelectTrigger>
                                <SelectContent
                                    alignItemWithTrigger={false}
                                    className="min-w-0"
                                >
                                    {ROLES.map((value) => (
                                        <SelectItem
                                            key={value}
                                            value={value}
                                            className="py-1.5"
                                        >
                                            <span className="flex flex-col items-start gap-0.5 whitespace-normal">
                                                <span>{tRoles(value)}</span>
                                                <span className="text-xs font-normal text-muted-foreground">
                                                    {tRoles(`${value}Description`)}
                                                </span>
                                            </span>
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    </div>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={pending}
                            onClick={() => {
                                setCreateOpen(false);
                                resetCreate();
                            }}
                        >
                            {tCommon("cancel")}
                        </Button>
                        <Button
                            disabled={pending || !targetValid}
                            onClick={() => void createRule()}
                        >
                            {t("createConfirm")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog
                open={deleteTarget !== null}
                onOpenChange={(open) => {
                    if (!open && !pending) {
                        setDeleteTarget(null);
                        setError(null);
                    }
                }}
            >
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("deleteTitle")}</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4">
                        {error ? (
                            <Alert variant="destructive">
                                <CircleAlertIcon />
                                <AlertTitle>{t("deleteFailed")}</AlertTitle>
                                <AlertDescription>{error}</AlertDescription>
                            </Alert>
                        ) : null}
                        {deleteTarget ? (
                            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                                <dt className="text-muted-foreground">{t("ruleKindLabel")}</dt>
                                <dd>{t(KIND_LABELS[ruleKind(deleteTarget)])}</dd>
                                <dt className="text-muted-foreground">{t("matchTargetLabel")}</dt>
                                <dd>
                                    <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                                        {ruleTarget(deleteTarget)}
                                    </code>
                                </dd>
                                <dt className="text-muted-foreground">{t("colRole")}</dt>
                                <dd>
                                    <RoleBadge role={deleteTarget.role} />
                                </dd>
                            </dl>
                        ) : null}
                        <p className="text-sm text-muted-foreground">{t("deleteDesc")}</p>
                    </div>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={pending}
                            onClick={() => {
                                setDeleteTarget(null);
                                setError(null);
                            }}
                        >
                            {tCommon("cancel")}
                        </Button>
                        <Button
                            variant="destructive"
                            disabled={pending}
                            onClick={() => void deleteRule()}
                        >
                            {tCommon("delete")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
