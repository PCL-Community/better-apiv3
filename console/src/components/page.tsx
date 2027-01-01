import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
    Breadcrumb,
    BreadcrumbItem,
    BreadcrumbLink,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useTranslations } from "@/lib/i18n";
import type { Role } from "@/lib/data";
import { CircleAlertIcon, CrownIcon, EyeIcon, PencilIcon, WrenchIcon } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Link } from "react-router";

export function usePageTitle(title?: string) {
    useEffect(() => {
        document.title = title ? `${title} | better-apiv3` : "better-apiv3";
    }, [title]);
}

export type Crumb = { label: string; to?: string };

export function PageContainer({
    children,
    className,
}: {
    children: React.ReactNode;
    className?: string;
}) {
    return <div className={cn("mx-auto w-full max-w-6xl py-1", className)}>{children}</div>;
}

export function PageHeader({
    title,
    description,
    actions,
    breadcrumbs,
}: {
    title: ReactNode;
    description?: ReactNode;
    actions?: ReactNode;
    breadcrumbs?: Crumb[];
}) {
    return (
        <header className="mb-6 flex flex-col gap-3">
            {breadcrumbs?.length ? (
                <Breadcrumb>
                    <BreadcrumbList>
                        {breadcrumbs.map((crumb, index) => (
                            <BreadcrumbItem key={`${crumb.label}-${index}`}>
                                {crumb.to ? (
                                    <>
                                        <BreadcrumbLink render={<Link to={crumb.to} />}>
                                            {crumb.label}
                                        </BreadcrumbLink>
                                        <BreadcrumbSeparator />
                                    </>
                                ) : (
                                    <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
                                )}
                            </BreadcrumbItem>
                        ))}
                    </BreadcrumbList>
                </Breadcrumb>
            ) : null}
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                    <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
                    {description ? (
                        <p className="text-sm text-muted-foreground">{description}</p>
                    ) : null}
                </div>
                {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
            </div>
        </header>
    );
}

export const ROLE_ICONS = {
    owner: CrownIcon,
    maintainer: WrenchIcon,
    editor: PencilIcon,
    viewer: EyeIcon,
} as const;

export const ROLE_BADGE_TONES: Record<Role, string> = {
    owner: "border-amber-500/40 text-amber-600 dark:text-amber-400",
    maintainer: "border-pink-500/40 text-pink-600 dark:text-pink-400",
    editor: "border-sky-500/40 text-sky-600 dark:text-sky-400",
    viewer: "text-muted-foreground",
};

export function RoleBadge({ role }: { role?: Role | null }) {
    const t = useTranslations("Roles");
    if (!role) {
        return <Badge variant="outline">{t("none")}</Badge>;
    }
    const Icon = ROLE_ICONS[role];
    return (
        <Badge
            variant="outline"
            className={ROLE_BADGE_TONES[role]}
        >
            <Icon />
            {t(role)}
        </Badge>
    );
}

export function LoadingState({ rows = 3 }: { rows?: number }) {
    return (
        <div
            className="space-y-3"
            role="status"
            aria-busy="true"
        >
            <Skeleton className="h-8 w-48" />
            {Array.from({ length: rows }, (_, index) => (
                <Skeleton
                    key={index}
                    className="h-12 w-full"
                />
            ))}
        </div>
    );
}

export function ErrorState({ message }: { message: string }) {
    const t = useTranslations("Common");
    return (
        <Alert variant="destructive">
            <CircleAlertIcon />
            <AlertTitle>{t("retry")}</AlertTitle>
            <AlertDescription>{message}</AlertDescription>
        </Alert>
    );
}
