import {
    createRootRouteWithContext,
    lazyRouteComponent,
    useRouterState,
    createRoute,
    createRouter,
    Outlet,
    type ErrorComponentProps,
} from "@tanstack/react-router";
import { type ReactNode, useEffect, useLayoutEffect } from "react";
import { ProjectFrame } from "@/components/project-frame";
import { activatePage, ApiClientError, startLoad } from "@/lib/api";
import AdminLayout from "@/views/admin/layout";
import GlobalError from "@/views/error";
import NotFound from "@/views/not-found";
import type { Account } from "./accounts";
import { PageData, PageQueries, queryClient, type PageInput } from "./queries";
import { messages } from "./language";
import { adminLink, PagePath, parseSearch, stringifySearch, useRouter } from "./navigation";
import { Reference } from "./reference";

function destination() {
    const url = new URLSearchParams(location.search).get("destination");

    if (!url || !/^\/admin(?:$|[/?])/.test(url)) {
        return "/admin";
    }

    const next = new URL(url, location.origin);

    return next.origin === location.origin && /^\/admin(?:$|\/)/.test(next.pathname)
        ? next.pathname + next.search
        : "/admin";
}

function Root() {
    const navigation = useRouter();

    useEffect(() => {
        function followLink(event: MouseEvent) {
            const url = adminLink(event);
            if (!url) {
                return;
            }

            event.preventDefault();
            if (url.href !== location.href) {
                const keepScroll =
                    event.target instanceof Element
                    && event.target.closest('[data-scroll="false"]');
                void navigation.push(url.href, { scroll: !keepScroll });
            }
        }

        function restore(event: PageTransitionEvent) {
            if (event.persisted) {
                location.reload();
            }
        }

        document.addEventListener("click", followLink);
        addEventListener("pageshow", restore);
        return () => {
            document.removeEventListener("click", followLink);
            removeEventListener("pageshow", restore);
        };
    }, [navigation]);

    return <Outlet />;
}

function Failure({ error }: ErrorComponentProps) {
    const router = useRouter();
    if (error instanceof ApiClientError) {
        if (error.status === 401) {
            return null;
        }
        if ([400, 403, 404].includes(error.status)) {
            return <NotFound />;
        }
    }

    return (
        <GlobalError
            error={error instanceof Error ? error : new Error("Page load failed")}
            reset={() => void router.refresh()}
        />
    );
}

type Session = { queries: PageQueries; account?: Account; path: string; signal: AbortSignal };
let active: Session | undefined;

function dataSearch(path: string, search: Record<string, string>) {
    if (path === "/login" || path.endsWith("/releases/new") || /\/releases\/[^/]+$/.test(path)) {
        return search;
    }
    if (path.endsWith("/sparkle") || /\/channels\/[^/]+$/.test(path)) {
        return { tab: search.tab };
    }
    if (/\/announcements\/[^/]+$/.test(path)) {
        return { locale: search.locale };
    }

    return {};
}

const root = createRootRouteWithContext<{ queryClient: typeof queryClient }>()({
    component: Root,
    errorComponent: Failure,
    notFoundComponent: NotFound,
    beforeLoad: async ({ location: target, cause, context }) => {
        const path = target.pathname;
        if (cause === "stay" && active?.path === path && !active.signal.aborted) {
            return active;
        }

        const signal = startLoad();
        const queries = new PageQueries(context.queryClient, path, signal);
        let account: Account | undefined;
        if (path !== "/docs") {
            try {
                account = await queries.account();
                signal.throwIfAborted();
                if (path === "/login") {
                    location.replace(destination());
                }
            } catch (error) {
                if (
                    path !== "/login"
                    || !(error instanceof ApiClientError)
                    || error.status !== 401
                ) {
                    throw error;
                }
            }
        }
        signal.throwIfAborted();
        active = { account, queries, path, signal };
        return active;
    },
});

const admin = createRoute({
    getParentRoute: () => root,
    path: "/admin",
    component: function Admin() {
        const { account, path, signal, queries } = admin.useRouteContext();
        useLayoutEffect(() => activatePage(signal), [signal]);

        if (!account) {
            return null;
        }
        return (
            <PagePath value={path}>
                <PageData value={queries}>
                    <AdminLayout session={account}>
                        <Outlet />
                    </AdminLayout>
                </PageData>
            </PagePath>
        );
    },
});

const project = createRoute({
    getParentRoute: () => admin,
    path: "organizations/$orgId/projects/$projectId",
    errorComponent: Failure,
    component: function Project() {
        const { orgId, projectId } = project.useParams();
        return (
            <ProjectFrame
                key={projectId}
                organizationId={orgId}
                projectId={projectId}
            >
                <Outlet />
            </ProjectFrame>
        );
    },
});

function validateParams(params: Record<string, unknown>) {
    if (
        !Object.values(params).every(
            (value) => typeof value === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(value),
        )
    ) {
        throw new ApiClientError(404, "NOT_FOUND", "Not found");
    }
}

function page<
    Parent extends typeof admin | typeof project,
    const Path extends string,
    Names extends string,
    Props extends { title: string },
>(
    parent: Parent,
    path: Path,
    load: () => Promise<{
        default: (props: NoInfer<Props>) => ReactNode;
        load: (input: PageInput<Names>) => Promise<Props>;
    }>,
) {
    const View = lazyRouteComponent(load);
    const route = createRoute({
        getParentRoute: () => parent,
        path,
        errorComponent: parent === admin ? Failure : undefined,
        loaderDeps: ({ search }) => dataSearch(path, search),
        shouldReload: ({ cause }) => cause !== "stay",
        loader: async ({ params, location, abortController, context }) => {
            validateParams(params);
            const { account, queries } = context;
            if (!account) {
                throw new ApiClientError(401, "UNAUTHORIZED", "Sign in required");
            }
            const [screen] = await Promise.all([load(), View.preload?.()]);
            abortController.signal.throwIfAborted();
            const data = await screen.load({
                params: params as Record<Names, string>,
                account,
                queries,
                searchParams: parseSearch(location.searchStr),
            });
            abortController.signal.throwIfAborted();
            return data;
        },
    });

    return route.update({
        component: function Page() {
            const data = route.useLoaderData();
            return (
                <>
                    <title>{`${data.title} | better-apiv3`}</title>
                    <View
                        key={route.useRouteContext().path}
                        {...data}
                    />
                </>
            );
        },
    });
}

const projectPages = project.addChildren([
    page(
        project,
        "/repositories/$format/settings",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/repositories/[format]/settings/page"),
    ),
    page(
        project,
        "/announcements/$announcementId",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/announcements/[announcementId]/page"),
    ),
    page(
        project,
        "/channels/$channelId",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/channels/[channelId]/page"),
    ),
    page(
        project,
        "/lobby/$serviceId",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/lobby/[serviceId]/page"),
    ),
    page(
        project,
        "/releases/new",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/releases/new/page"),
    ),
    page(
        project,
        "/releases/$releaseId",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/releases/[releaseId]/page"),
    ),
    page(
        project,
        "/repositories/$format",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/repositories/[format]/page"),
    ),
    page(
        project,
        "/settings/locales",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/settings/locales/page"),
    ),
    page(
        project,
        "/settings/repository",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/settings/repository/page"),
    ),
    page(
        project,
        "/settings/signing-keys",
        () =>
            import("@/views/admin/organizations/[orgId]/projects/[projectId]/settings/signing-keys/page"),
    ),
    page(
        project,
        "/announcements",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/announcements/page"),
    ),
    page(
        project,
        "/channels",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/channels/page"),
    ),
    page(
        project,
        "/lobby",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/lobby/page"),
    ),
    page(
        project,
        "/mirrors",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/mirrors/page"),
    ),
    page(
        project,
        "/releases",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/releases/page"),
    ),
    page(
        project,
        "/repositories",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/repositories/page"),
    ),
    page(
        project,
        "/settings",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/settings/page"),
    ),
    page(
        project,
        "/sparkle",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/sparkle/page"),
    ),
    page(
        project,
        "/targets",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/targets/page"),
    ),
    page(
        project,
        "/",
        () => import("@/views/admin/organizations/[orgId]/projects/[projectId]/page"),
    ),
]);

const adminPages = admin.addChildren([
    page(
        admin,
        "/organizations/$orgId/access-rules",
        () => import("@/views/admin/organizations/[orgId]/access-rules/page"),
    ),
    page(
        admin,
        "/organizations/$orgId/audit",
        () => import("@/views/admin/organizations/[orgId]/audit/page"),
    ),
    page(
        admin,
        "/organizations/$orgId/members",
        () => import("@/views/admin/organizations/[orgId]/members/page"),
    ),
    page(
        admin,
        "/organizations/$orgId/projects",
        () => import("@/views/admin/organizations/[orgId]/projects/page"),
    ),
    page(
        admin,
        "/organizations/$orgId/settings",
        () => import("@/views/admin/organizations/[orgId]/settings/page"),
    ),
    page(admin, "/organizations/$orgId", () => import("@/views/admin/organizations/[orgId]/page")),
    page(admin, "/security", () => import("@/views/admin/security/page")),
    page(admin, "/", () => import("@/views/admin/page")),
    projectPages,
]);

const routeTree = root.addChildren([
    createRoute({
        getParentRoute: () => root,
        path: "/login",
        component: lazyRouteComponent(() => import("@/views/login/page")),
    }),
    createRoute({
        getParentRoute: () => root,
        path: "/docs",
        component: () => <Reference admin={false} />,
    }),
    createRoute({
        getParentRoute: () => root,
        path: "/admin/docs",
        component: () => <Reference admin />,
    }),
    adminPages,
]);

export const router = createRouter({
    context: { queryClient },
    routeTree,
    InnerWrap: function Ready({ children }) {
        const initial = useRouterState({ select: (state) => state.matches.length === 0 });
        return (
            <>
                {initial && (
                    <div
                        role="status"
                        aria-busy="true"
                        aria-label={messages.Common.loadingAriaLabel}
                    />
                )}
                {children}
            </>
        );
    },
    parseSearch,
    stringifySearch,
    defaultPreload: false,
    defaultPreloadStaleTime: 0,
    defaultGcTime: 0,
    caseSensitive: true,
});
