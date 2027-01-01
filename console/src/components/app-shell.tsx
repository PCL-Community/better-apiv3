import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button, buttonVariants } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LanguageMenu } from "@/components/language-menu";
import { accountQuery, organizationQuery, projectSettingsQuery } from "@/lib/data";
import { RoleBadge } from "@/components/page";
import { apiFetch } from "@/lib/api";
import { useTranslations } from "@/lib/i18n";
import { queryClient } from "@/lib/query";
import { useColorMode, type ColorMode } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
    BookOpenIcon,
    ChevronDownIcon,
    HomeIcon,
    LogOutIcon,
    MonitorIcon,
    MoonIcon,
    ShieldCheckIcon,
    SunIcon,
} from "lucide-react";
import { useRef } from "react";
import { Link, Outlet, useNavigate, useParams } from "react-router";

const COLOR_MODES: Array<{ value: ColorMode; icon: React.ReactNode; key: string }> = [
    { value: "day", icon: <SunIcon />, key: "themeDay" },
    { value: "night", icon: <MoonIcon />, key: "themeNight" },
    { value: "auto", icon: <MonitorIcon />, key: "themeAuto" },
];

export function AppShell({ children }: { children?: React.ReactNode }) {
    const { data: account } = useQuery(accountQuery);
    const tNav = useTranslations("Nav");
    const tProjects = useTranslations("Projects");
    const { mode, resolved, setMode } = useColorMode();
    const { orgId, projectId } = useParams();
    const navigate = useNavigate();
    const organizations = account?.organizations ?? [];
    const activeOrg = orgId ? organizations.find((org) => org.id === orgId) : undefined;
    const { data: project } = useQuery({
        ...projectSettingsQuery(projectId ?? ""),
        enabled: Boolean(projectId),
    });
    const { data: orgDetail } = useQuery({
        ...organizationQuery(orgId ?? ""),
        enabled: Boolean(orgId && projectId),
    });
    const user = account?.user;
    const orgAnchor = useRef<HTMLDivElement>(null);
    const projectAnchor = useRef<HTMLDivElement>(null);

    async function signOut() {
        try {
            await apiFetch("/control/logout", { method: "POST" });
        } finally {
            queryClient.clear();
            location.replace("/login");
        }
    }

    return (
        <div className="flex min-h-svh flex-col">
            <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b bg-background px-4">
                <div className="flex min-w-0 items-center gap-1.5">
                    <Link
                        to="/admin"
                        className="flex items-center gap-2 rounded-md px-1.5 py-1 text-[15px] font-semibold hover:bg-muted"
                    >
                        <img
                            src="/icon.svg"
                            alt=""
                            width={18}
                            height={18}
                            className="size-[18px] [image-rendering:pixelated]"
                        />
                        <span className="hidden sm:inline">better-apiv3</span>
                    </Link>
                    <span className="pl-1 text-border">/</span>
                    <div
                        ref={orgAnchor}
                        className="flex items-center rounded-md transition-colors hover:bg-muted has-[[aria-expanded=true]]:bg-muted dark:hover:bg-muted/50"
                    >
                        <Link
                            to={orgId ? `/admin/organizations/${orgId}` : "/admin"}
                            className="flex h-8 max-w-52 items-center px-2.5 text-sm text-muted-foreground hover:text-foreground"
                        >
                            <span className="truncate">{activeOrg?.name ?? tNav("allOrgs")}</span>
                        </Link>
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                render={
                                    <button
                                        type="button"
                                        className="flex h-8 items-center justify-center rounded-r-md px-1.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                                        aria-label={tNav("switchOrg")}
                                    >
                                        <ChevronDownIcon className="size-4" />
                                    </button>
                                }
                            />
                            <DropdownMenuContent
                                anchor={orgAnchor}
                                align="start"
                                className="w-64"
                            >
                                <DropdownMenuRadioGroup
                                    value={orgId ?? "all"}
                                    onValueChange={(value) => {
                                        navigate(
                                            value === "all"
                                                ? "/admin"
                                                : `/admin/organizations/${value}`,
                                        );
                                    }}
                                >
                                    <DropdownMenuRadioItem
                                        value="all"
                                        className="gap-2"
                                    >
                                        <HomeIcon className="size-4 text-muted-foreground" />
                                        <span>{tNav("allOrgs")}</span>
                                    </DropdownMenuRadioItem>
                                    <DropdownMenuSeparator />
                                    {organizations.length === 0 ? (
                                        <DropdownMenuItem disabled>
                                            {tNav("noAccessibleOrgs")}
                                        </DropdownMenuItem>
                                    ) : (
                                        organizations.map((org) => (
                                            <DropdownMenuRadioItem
                                                key={org.id}
                                                value={org.id}
                                                className="gap-2"
                                            >
                                                <span className="truncate">{org.name}</span>
                                                <span className="ml-auto">
                                                    <RoleBadge role={org.role} />
                                                </span>
                                            </DropdownMenuRadioItem>
                                        ))
                                    )}
                                </DropdownMenuRadioGroup>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>

                    {projectId ? (
                        <>
                            <span className="text-border">/</span>
                            <div
                                ref={projectAnchor}
                                className="flex items-center rounded-md transition-colors hover:bg-muted has-[[aria-expanded=true]]:bg-muted dark:hover:bg-muted/50"
                            >
                                <Link
                                    to={`/admin/organizations/${orgId}/projects/${projectId}`}
                                    className="flex h-8 max-w-52 items-center px-2.5 text-sm text-muted-foreground hover:text-foreground"
                                >
                                    <span className="truncate">{project?.name ?? "…"}</span>
                                </Link>
                                <DropdownMenu>
                                    <DropdownMenuTrigger
                                        render={
                                            <button
                                                type="button"
                                                className="flex h-8 items-center justify-center rounded-r-md px-1.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                                                aria-label={tProjects("switchProject")}
                                            >
                                                <ChevronDownIcon className="size-4" />
                                            </button>
                                        }
                                    />
                                    <DropdownMenuContent
                                        anchor={projectAnchor}
                                        align="start"
                                        className="w-56"
                                    >
                                        <DropdownMenuRadioGroup
                                            value={projectId}
                                            onValueChange={(value) => {
                                                if (typeof value === "string") {
                                                    navigate(
                                                        `/admin/organizations/${orgId}/projects/${value}`,
                                                    );
                                                }
                                            }}
                                        >
                                            {(orgDetail?.projects ?? []).map((item) => (
                                                <DropdownMenuRadioItem
                                                    key={item.id}
                                                    value={item.id}
                                                    className="gap-2"
                                                >
                                                    <span className="truncate">{item.name}</span>
                                                </DropdownMenuRadioItem>
                                            ))}
                                        </DropdownMenuRadioGroup>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </div>
                        </>
                    ) : null}
                </div>

                <div className="flex items-center gap-1">
                    <Link
                        to="/admin/docs"
                        className={cn(
                            buttonVariants({ variant: "ghost" }),
                            "gap-1.5 font-normal text-muted-foreground hover:text-foreground",
                        )}
                    >
                        <BookOpenIcon />
                        <span className="hidden sm:inline">{tNav("apiDocs")}</span>
                    </Link>
                    <span
                        className="mx-1 h-4 w-px bg-border"
                        aria-hidden="true"
                    />
                    <LanguageMenu compact />

                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="text-muted-foreground hover:text-foreground"
                                    aria-label={tNav("themeAriaLabel", {
                                        mode: tNav(
                                            COLOR_MODES.find((item) => item.value === mode)?.key
                                                ?? "themeAuto",
                                        ),
                                    })}
                                    title={tNav("themeTitle", {
                                        mode:
                                            resolved === "dark"
                                                ? tNav("themeNight")
                                                : tNav("themeDay"),
                                    })}
                                >
                                    {mode === "day" ? (
                                        <SunIcon />
                                    ) : mode === "night" ? (
                                        <MoonIcon />
                                    ) : (
                                        <MonitorIcon />
                                    )}
                                </Button>
                            }
                        />
                        <DropdownMenuContent
                            align="end"
                            className="w-44"
                        >
                            <DropdownMenuGroup>
                                {COLOR_MODES.map((item) => (
                                    <DropdownMenuItem
                                        key={item.value}
                                        onClick={() => setMode(item.value)}
                                    >
                                        {item.icon}
                                        {tNav(item.key)}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuGroup>
                        </DropdownMenuContent>
                    </DropdownMenu>

                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={
                                <Button
                                    variant="ghost"
                                    className="gap-2 text-muted-foreground hover:text-foreground"
                                >
                                    <Avatar className="size-6">
                                        {user?.image ? (
                                            <AvatarImage
                                                src={user.image}
                                                alt=""
                                            />
                                        ) : null}
                                        <AvatarFallback>
                                            {(user?.name ?? user?.login ?? "?")
                                                .slice(0, 1)
                                                .toUpperCase()}
                                        </AvatarFallback>
                                    </Avatar>
                                    <span className="hidden max-w-40 truncate font-medium text-foreground sm:inline">
                                        {user?.name ?? user?.login}
                                    </span>
                                    <ChevronDownIcon className="-mr-0.5 text-muted-foreground" />
                                </Button>
                            }
                        />
                        <DropdownMenuContent
                            align="end"
                            className="w-56"
                        >
                            <DropdownMenuGroup>
                                <DropdownMenuLabel>
                                    <div className="text-sm font-semibold text-foreground">
                                        {user?.name ?? user?.login}
                                    </div>
                                    <div className="text-xs font-normal text-muted-foreground">
                                        {user?.email}
                                    </div>
                                </DropdownMenuLabel>
                            </DropdownMenuGroup>
                            <DropdownMenuSeparator />
                            <DropdownMenuGroup>
                                <DropdownMenuItem
                                    className="gap-2"
                                    render={<Link to="/admin/security" />}
                                >
                                    <ShieldCheckIcon />
                                    {tNav("accountSecurity")}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    variant="destructive"
                                    onClick={signOut}
                                    className="gap-2"
                                >
                                    <LogOutIcon />
                                    {tNav("signOut")}
                                </DropdownMenuItem>
                            </DropdownMenuGroup>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </header>
            <main className="w-full flex-1 px-6 py-6">{children ?? <Outlet />}</main>
        </div>
    );
}
