import "server-only";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getAuth } from "./auth";
import { resolveSession } from "./session";
import type { AuthSession } from "./types";

export async function getServerSession(): Promise<AuthSession | null> {
  return resolveSession(getAuth(), await headers());
}

export async function requireServerSession(): Promise<AuthSession> {
  const session = await getServerSession();
  if (!session) {
    redirect("/login");
  }
  return session;
}
