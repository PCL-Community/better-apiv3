import "server-only";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getAuth } from "./auth";
import { getE2ESession } from "./e2e";
import { resolveSession } from "./session";
import type { AuthSession } from "./types";

export async function getServerSession(): Promise<AuthSession | null> {
    return getE2ESession() ?? (await resolveSession(getAuth(), await headers()));
}

export async function requireServerSession(): Promise<AuthSession> {
    const session = await getServerSession();
    if (!session) {
        redirect("/login");
    }
    return session;
}
