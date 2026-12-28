import "next/dist/server/node-environment";

import { config } from "@/proxy";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { expect, it } from "vitest";

it("streams build uploads without proxy buffering while keeping the admin proxy active", () => {
    const id = "2d4b285d-384c-43db-9a4a-3809eb034706";
    const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });
    expect(matches(`/api/v3/automation/plans/${id}/files`)).toBe(false);
    expect(matches(`/api/v3/organizations/${id}/projects/${id}/automation/${id}/publish`)).toBe(
        true,
    );
    expect(matches(`/admin/organizations/${id}/projects/${id}/releases/new`)).toBe(true);
});
