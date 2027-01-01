import { createFileRoute } from "@tanstack/react-router";

import { Reference } from "@/features/docs/reference";

export const Route = createFileRoute("/docs")({
    component: () => <Reference admin={false} />,
});
