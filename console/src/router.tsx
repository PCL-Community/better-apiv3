import { ErrorState } from "@/components/page";
import { accountQuery } from "@/lib/data";
import { ApiClientError } from "@/lib/api";
import { queryClient } from "@/lib/query";
import { createBrowserRouter, Outlet, redirect, useRouteError } from "react-router";
import { AppShell } from "@/components/app-shell";
import { LoginPage } from "@/pages/login";
import { AdminHomePage } from "@/pages/admin-home";
import { OrgLayout } from "@/pages/org-layout";
import { OrgOverviewPage } from "@/pages/org-overview";
import { OrgMembersPage } from "@/pages/org-members";
import { OrgAccessRulesPage } from "@/pages/org-access-rules";
import { OrgAuditPage } from "@/pages/org-audit";
import { OrgSettingsPage } from "@/pages/org-settings";
import { OrgProjectsPage } from "@/pages/org-projects";
import { ProjectLayout } from "@/pages/project-layout";
import { ProjectOverviewPage } from "@/pages/project-overview";
import { ProjectSettingsGeneralPage } from "@/pages/project-settings-general";
import { ProjectSettingsLocalesPage } from "@/pages/project-settings-locales";
import { ReleasesListPage } from "@/pages/releases-list";
import { AnnouncementsListPage } from "@/pages/announcements-list";
import { AnnouncementEditorPage } from "@/pages/announcement-editor";
import { ReleaseNewPage } from "@/pages/release-new";
import { DocsPage, PlaceholderPage } from "@/pages/placeholders";
import { NotFoundPage } from "@/pages/not-found";
import { SecurityPage } from "@/pages/security";

function safeDestination(value: string | null): string {
    return value && /^\/admin(?:$|[/?])/.test(value) ? value : "/admin";
}

async function sessionLoader({ request }: { request: Request }) {
    try {
        return await queryClient.ensureQueryData(accountQuery);
    } catch (error) {
        if (error instanceof ApiClientError && error.status === 401) {
            const url = new URL(request.url);
            throw redirect(
                `/login?${new URLSearchParams({
                    destination: url.pathname + url.search,
                })}`,
            );
        }
        throw error;
    }
}

async function loginLoader({ request }: { request: Request }) {
    try {
        await queryClient.ensureQueryData(accountQuery);
    } catch {
        return null;
    }
    const url = new URL(request.url);
    return redirect(safeDestination(url.searchParams.get("destination")));
}

function AuthGate() {
    return <AppShell />;
}

function RootError() {
    const error = useRouteError();
    const message =
        error instanceof Error
            ? error.message
            : typeof error === "string"
              ? error
              : "Unexpected error";
    return (
        <div className="mx-auto max-w-xl p-8">
            <ErrorState message={message} />
        </div>
    );
}

export const router = createBrowserRouter([
    {
        path: "/login",
        element: <LoginPage />,
        loader: loginLoader,
        errorElement: <RootError />,
    },
    { path: "/docs", element: <DocsPage admin={false} />, errorElement: <RootError /> },
    { path: "/", element: <Outlet />, errorElement: <RootError /> },
    {
        element: <AuthGate />,
        loader: sessionLoader,
        errorElement: <RootError />,
        children: [
            { path: "/admin", element: <AdminHomePage /> },
            { path: "/admin/docs", element: <DocsPage admin /> },
            { path: "/admin/security", element: <SecurityPage /> },
            {
                path: "/admin/organizations/:orgId",
                element: <OrgLayout />,
                children: [
                    { index: true, element: <OrgOverviewPage /> },
                    { path: "projects", element: <OrgProjectsPage /> },
                    { path: "members", element: <OrgMembersPage /> },
                    { path: "access-rules", element: <OrgAccessRulesPage /> },
                    { path: "audit", element: <OrgAuditPage /> },
                    { path: "settings", element: <OrgSettingsPage /> },
                ],
            },
            {
                path: "/admin/organizations/:orgId/projects/:projectId",
                element: <ProjectLayout />,
                children: [
                    { index: true, element: <ProjectOverviewPage /> },
                    { path: "releases", element: <ReleasesListPage /> },
                    {
                        path: "releases/new",
                        element: <ReleaseNewPage />,
                    },
                    {
                        path: "releases/:releaseId",
                        element: <PlaceholderPage section="releases" />,
                    },
                    {
                        path: "announcements",
                        element: <AnnouncementsListPage />,
                    },
                    {
                        path: "announcements/:announcementId",
                        element: <AnnouncementEditorPage />,
                    },
                    { path: "lobby", element: <PlaceholderPage section="lobby" /> },
                    {
                        path: "lobby/:serviceId",
                        element: <PlaceholderPage section="lobby" />,
                    },
                    { path: "mirrors", element: <PlaceholderPage section="mirrors" /> },
                    {
                        path: "repositories",
                        element: <PlaceholderPage section="repositories" />,
                    },
                    {
                        path: "repositories/:format",
                        element: <PlaceholderPage section="repositories" />,
                    },
                    {
                        path: "repositories/:format/settings",
                        element: <PlaceholderPage section="repositories" />,
                    },
                    { path: "sparkle", element: <PlaceholderPage section="sparkle" /> },
                    { path: "channels", element: <PlaceholderPage section="channels" /> },
                    {
                        path: "channels/:channelId",
                        element: <PlaceholderPage section="channels" />,
                    },
                    { path: "targets", element: <PlaceholderPage section="targets" /> },
                    {
                        path: "settings",
                        element: <ProjectSettingsGeneralPage />,
                    },
                    {
                        path: "settings/locales",
                        element: <ProjectSettingsLocalesPage />,
                    },
                    {
                        path: "settings/repository",
                        element: <PlaceholderPage section="repository" />,
                    },
                    {
                        path: "settings/signing-keys",
                        element: <PlaceholderPage section="signingKeys" />,
                    },
                ],
            },
        ],
    },
    { path: "*", element: <NotFoundPage />, errorElement: <RootError /> },
]);
