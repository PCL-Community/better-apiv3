import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";
import { useEffect } from "react";

import NotFound from "@/app/not-found";
import { Failure } from "@/app/route-error";

export const Route = createRootRouteWithContext<{
    queryClient: QueryClient;
    currentPath: () => string | undefined;
}>()({
    component: Root,
    errorComponent: Failure,
    notFoundComponent: NotFound,
});

function Root() {
    useEffect(() => {
        function restore(event: PageTransitionEvent) {
            if (event.persisted) {
                location.reload();
            }
        }

        addEventListener("pageshow", restore);
        return () => removeEventListener("pageshow", restore);
    }, []);

    return <Outlet />;
}
