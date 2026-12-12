import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { changePassword } from "@/app/admin/users/actions";

export const dynamic = "force-dynamic";

export default async function PasswordPage({ searchParams = Promise.resolve({}) }: { searchParams?: Promise<{ required?: string; error?: string }> }) {
  const [user, params] = await Promise.all([currentUser({ allowPasswordChange: true }), searchParams]);
  if (!user) redirect("/login");
  return <main className="grid min-h-screen place-items-center bg-mist px-5 py-10">
    <section className="card w-full max-w-lg p-8">
      <p className="text-xs font-bold uppercase tracking-widest text-teal">Account security</p>
      <h1 className="mt-3 text-2xl font-semibold">{user.mustChangePassword || params.required ? "Set a new password" : "Change password"}</h1>
      <p className="mt-2 text-sm text-slate-600">Use at least 12 characters. Password values are hashed before storage and are never written to audit logs.</p>
      {params.error && <p role="alert" className="mt-4 rounded bg-red-50 p-3 text-sm text-red-800">Password change failed: {params.error.replaceAll("-", " ")}.</p>}
      <form action={changePassword} className="mt-6 space-y-4">
        <label className="block text-sm font-medium">Current password<input name="currentPassword" type="password" required minLength={1} maxLength={128} autoComplete="current-password" className="mt-1 w-full rounded-lg border border-slate-300 p-3" /></label>
        <label className="block text-sm font-medium">New password<input name="newPassword" type="password" required minLength={12} maxLength={128} autoComplete="new-password" className="mt-1 w-full rounded-lg border border-slate-300 p-3" /></label>
        <label className="block text-sm font-medium">Confirm new password<input name="confirmPassword" type="password" required minLength={12} maxLength={128} autoComplete="new-password" className="mt-1 w-full rounded-lg border border-slate-300 p-3" /></label>
        <button className="w-full rounded-lg bg-teal px-4 py-3 font-semibold text-white">Change password</button>
      </form>
    </section>
  </main>;
}
