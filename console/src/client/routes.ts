import { notFound } from "./navigation";
import type { ReactNode } from "react";

type Segment<S extends string> = S extends `:${infer K}` ? K : never;
type Keys<S extends string> = S extends `${infer A}/${infer B}` ? Segment<A> | Keys<B> : Segment<S>;

type Properties<P extends string> = {
    params: Promise<Record<Keys<P>, string>>;
    searchParams: Promise<Record<string, string>>;
};

type Page<P extends string> = {
    default: (props: Properties<P>) => ReactNode;
    generateMetadata?: (props: Properties<P>) => Promise<{ title?: unknown }>;
};

function route<P extends string>(pattern: P, load: () => Promise<Page<P>>) {
    const segments = pattern.split("/");

    return (parts: string[], query: URLSearchParams) => {
        if (parts.length !== segments.length) {
            return;
        }

        const params: Record<string, string> = {};

        for (const [i, segment] of segments.entries()) {
            if (segment.startsWith(":")) {
                if (!/^[a-zA-Z0-9-]{1,64}$/.test(parts[i])) {
                    return;
                }

                params[segment.slice(1)] = parts[i];
            } else if (segment !== parts[i]) {
                return;
            }
        }

        return async () => {
            const screen = await load();
            const props = {
                params: Promise.resolve(params as Record<Keys<P>, string>),
                searchParams: Promise.resolve(Object.fromEntries(query)),
            };

            const [element, meta] = await Promise.all([
                screen.default(props),
                screen.generateMetadata?.(props),
            ]);

            return { element, title: meta?.title };
        };
    };
}

const routes = [
    route(
        "/admin/organizations/:orgId/projects/:projectId/repositories/:format/settings",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/repositories/[format]/settings/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/announcements/:announcementId",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/announcements/[announcementId]/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/channels/:channelId",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/channels/[channelId]/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/lobby/:serviceId",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/lobby/[serviceId]/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/releases/new",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/releases/new/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/releases/:releaseId",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/releases/[releaseId]/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/repositories/:format",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/repositories/[format]/page"),
    ),

    route(
        "/admin/organizations/:orgId/projects/:projectId/settings/locales",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/settings/locales/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/settings/repository",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/settings/repository/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/settings/signing-keys",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/settings/signing-keys/page"),
    ),

    route(
        "/admin/organizations/:orgId/projects/:projectId/announcements",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/announcements/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/channels",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/channels/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/lobby",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/lobby/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/mirrors",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/mirrors/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/releases",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/releases/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/repositories",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/repositories/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/settings",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/settings/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/sparkle",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/sparkle/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId/targets",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/targets/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects/:projectId",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/page"),
    ),

    route(
        "/admin/organizations/:orgId/access-rules",
        () => import("@/views/admin/organizations/[orgId]/access-rules/page"),
    ),
    route(
        "/admin/organizations/:orgId/audit",
        () => import("@/views/admin/organizations/[orgId]/audit/page"),
    ),
    route(
        "/admin/organizations/:orgId/members",
        () => import("@/views/admin/organizations/[orgId]/members/page"),
    ),
    route(
        "/admin/organizations/:orgId/projects",
        () => import("@/views/admin/organizations/[orgId]/projects/page"),
    ),
    route(
        "/admin/organizations/:orgId/settings",
        () => import("@/views/admin/organizations/[orgId]/settings/page"),
    ),
    route("/admin/organizations/:orgId", () => import("@/views/admin/organizations/[orgId]/page")),

    route("/admin/security", () => import("@/views/admin/security/page")),
    route("/admin", () => import("@/views/admin/page")),
    route("/login", () => import("@/views/login/page")),
];

export async function renderPage(url: URL) {
    const parts = url.pathname.split("/");

    for (const match of routes) {
        const render = match(parts, url.searchParams);

        if (render) {
            return render();
        }
    }

    notFound();
}
