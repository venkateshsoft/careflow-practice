import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createUserSession, LEGACY_DEMO_COOKIE_NAME, LEGACY_PASSWORDLESS_SESSION_COOKIE_NAME, SESSION_COOKIE_NAME, SESSION_LIFETIME_SECONDS } from "@/lib/auth";
import { db } from "@/lib/db";
import { verifyPassword } from "@/lib/password";
import { clearLoginFailures, isLoginBlocked, loginThrottleKeys, normalizedClientAddress, recordFailedLogin, reserveAccountLoginAttempt } from "@/lib/login-throttle";
import { z } from "zod";

async function login(formData: FormData) {
  "use server";

  const parsedEmail = z.string().trim().email().max(254).safeParse(formData.get("email"));
  if (!parsedEmail.success) redirect("/login?error=signin");
  const email = parsedEmail.data.toLowerCase();
  const password = String(formData.get("password") ?? "");
  const requestHeaders = await headers();
  const clientAddress = normalizedClientAddress(requestHeaders.get("x-real-ip"));
  const throttleKeys = loginThrottleKeys(email, clientAddress);

  let blocked: boolean;
  try {
    blocked = await isLoginBlocked(throttleKeys);
  } catch {
    redirect("/login?error=signin");
  }
  if (blocked) redirect("/login?error=signin");

  try {
    const accountRiskKey = throttleKeys.find((key) => key.scope === "account-risk");
    const delayMs = accountRiskKey ? await reserveAccountLoginAttempt(accountRiskKey) : 0;
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  } catch {
    redirect("/login?error=signin");
  }

  let user: { id: string; active: boolean; passwordHash: string | null; mustChangePassword: boolean; passwordExpiresAt: Date | null } | null = null;
  try {
    user = await db.user.findUnique({
      where: { email },
      select: { id: true, active: true, passwordHash: true, mustChangePassword: true, passwordExpiresAt: true },
    });
  } catch {
    redirect("/login?error=signin");
  }

  const passwordMatches = await verifyPassword(password, user?.passwordHash ?? null);
  if (!user?.active || !passwordMatches || (user.passwordExpiresAt !== null && user.passwordExpiresAt.getTime() <= Date.now())) {
    try {
      await recordFailedLogin(throttleKeys);
    } catch {
      redirect("/login?error=signin");
    }
    redirect("/login?error=signin");
  }

  try {
    await clearLoginFailures(throttleKeys.filter((key) => key.scope !== "address"));
  } catch {
    redirect("/login?error=signin");
  }

  const cookieStore = await cookies();
  let session: Awaited<ReturnType<typeof createUserSession>>;
  try {
    session = await createUserSession(
      user.id,
      cookieStore.get(SESSION_COOKIE_NAME)?.value,
    );
  } catch {
    redirect("/login?error=signin");
  }

  cookieStore.set(SESSION_COOKIE_NAME, session.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: session.expiresAt,
    maxAge: SESSION_LIFETIME_SECONDS,
  });
  cookieStore.delete(LEGACY_DEMO_COOKIE_NAME);
  cookieStore.delete(LEGACY_PASSWORDLESS_SESSION_COOKIE_NAME);
  redirect(user.mustChangePassword ? "/account/password?required=1" : "/");
}

export default async function LoginPage({ searchParams = Promise.resolve({}) }: { searchParams?: Promise<{ error?: string }> }) {
  const params = await searchParams;
  return (
    <main className="grid min-h-screen place-items-center px-6">
      <section className="card w-full max-w-md p-8">
        <div className="mb-8">
          <p className="text-xs font-bold tracking-[.18em] text-teal">
            CAREFLOW PRACTICE
          </p>
        <h1 className="mt-3 text-3xl font-semibold">Sign in to CareFlow</h1>
          <p className="mt-2 text-sm text-slate-500">
            Synthetic data only. No PHI or live transactions.
          </p>
        </div>
        <form action={login} className="space-y-4">
          <label className="block text-sm font-medium">Email
            <input required type="email" name="email" autoComplete="username" maxLength={254} className="mt-1 w-full rounded-lg border border-slate-300 p-3" />
          </label>
          <label className="block text-sm font-medium">Password
            <input required type="password" name="password" autoComplete="current-password" maxLength={128} className="mt-1 w-full rounded-lg border border-slate-300 p-3" />
          </label>
          <button className="w-full rounded-lg bg-teal px-4 py-3 font-semibold text-white">Sign in</button>
          {params.error && <p role="alert" className="text-sm text-red-700">Sign-in failed. Check your credentials or contact your administrator.</p>}
        </form>
        <p className="mt-7 text-xs leading-5 text-slate-500">
          This synthetic-data demonstration is not approved for live clinical
          use and does not claim HIPAA compliance.
        </p>
      </section>
    </main>
  );
}
