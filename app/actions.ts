"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  LEGACY_DEMO_COOKIE_NAME,
  LEGACY_PASSWORDLESS_SESSION_COOKIE_NAME,
  revokeUserSession,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";

export async function signOut() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  try {
    if (token) await revokeUserSession(token);
  } catch {
    // Log only a fixed message; never include the token or error details.
    console.error("Failed to revoke session during logout.");
    redirect("/logout-error");
  }

  cookieStore.delete(SESSION_COOKIE_NAME);
  cookieStore.delete(LEGACY_DEMO_COOKIE_NAME);
  cookieStore.delete(LEGACY_PASSWORDLESS_SESSION_COOKIE_NAME);
  redirect("/login");
}
