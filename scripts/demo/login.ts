import { NextResponse } from "next/server";
import { getAuth } from "./auth";
import { LOCALE_COOKIE } from "./browser-settings";
import { organizationId, owner, projectId } from "./fixtures";
import { requireDemo } from "./guard";
import { selectToolkit } from "./toolkit";

export async function GET(request: Request) {
    const { host, origin } = requireDemo();
    const site = request.headers.get("sec-fetch-site");
    const navigation =
        request.headers.get("sec-fetch-user") === "?1" &&
        request.headers.get("sec-fetch-dest") === "document";
    if (
        request.headers.get("host") !== host ||
        (
            site && site !== "none" && site !== "same-origin" && !navigation
        )
    ) {
        return new Response(null, { status: 403 });
    }
    const params = new URL(request.url).searchParams;
    const github = params.get("github") === "1";
    const repository = github || params.get("guide") === "1";
    const project = repository && !params.has("linked")
        ? await selectToolkit()
        : projectId;
    const projects = "/admin/organizations/" + organizationId + "/projects";
    const target = project
        ? projects + "/" + project + (
        repository
            ? "/settings/repository"
            : ""
    )
        : projects;
    const response = NextResponse.redirect(new URL(target, origin), 303);
    response.headers.set("Cache-Control", "private, no-store");
    const ctx = await getAuth().$context;
    const { cookies } = await ctx.test.login({ userId: owner });
    const options = { httpOnly: true, path: "/", sameSite: "lax", maxAge: 1800 } as const;
    for (const { name, value } of cookies) {
        response.cookies.set(name, value, options);
    }
    if (!request.headers.get("cookie")?.includes(LOCALE_COOKIE + "=")) {
        response.cookies.set(LOCALE_COOKIE, "zh-CN", { path: "/", sameSite: "lax" });
    }
    response.cookies.set("demo-github",
        github
            ? "1"
            : "0",
        options,
    );
    return response;
}
