import { redirect } from "next/navigation";
import Link from "next/link";
import AppShell from "@/components/AppShell";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { canManageUsers } from "@/lib/user-management";
import { createStaff, resetStaffPassword, updateStaff } from "./actions";

export const dynamic = "force-dynamic";

const roles = ["ADMIN", "PROVIDER", "CLINICAL_STAFF", "RECEPTIONIST", "BILLING"] as const;

export default async function UserManagementPage({ searchParams = Promise.resolve({}) }: { searchParams?: Promise<{ error?: string; created?: string; updated?: string; "password-reset"?: string }> }) {
  const actor = await currentUser();
  if (!actor || !canManageUsers(actor)) redirect("/");
  const [users, params] = await Promise.all([
    db.user.findMany({ where: { practiceId: actor.practiceId }, select: {
      id: true, displayName: true, email: true, role: true, active: true, providerId: true,
      provider: { select: { displayName: true } },
    }, orderBy: [{ displayName: "asc" }, { email: "asc" }] }),
    searchParams,
  ]);
  const inactiveProviderIds = [...new Set(users.flatMap((member) => member.providerId ? [member.providerId] : []))];
  const [activeProviders, inactiveLinkedProviders] = await Promise.all([
    db.provider.findMany({ where: { practiceId: actor.practiceId, active: true }, select: { id: true, displayName: true, active: true }, orderBy: { displayName: "asc" } }),
    inactiveProviderIds.length ? db.provider.findMany({ where: { practiceId: actor.practiceId, active: false, id: { in: inactiveProviderIds } }, select: { id: true, displayName: true, active: true }, orderBy: { displayName: "asc" } }) : Promise.resolve([]),
  ]);
  const providersForEditing = [...activeProviders, ...inactiveLinkedProviders];
  const errorText = params.error?.replaceAll("-", " ");

  return <AppShell user={actor} active="User Management">
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div><p className="text-xs font-bold uppercase tracking-widest text-teal">Practice administration</p><h1 className="mt-2 text-3xl font-semibold">User management</h1><p className="mt-2 text-sm text-slate-500">Manage staff access for {actor.practice.name}.</p></div>
      <Link href="/account/password" className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold">Change your password</Link>
    </div>
    {errorText && <p role="alert" className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">Could not complete the request: {errorText}. Check the submitted values and clinic access rules.</p>}
    {(params.created || params.updated || params["password-reset"]) && <p role="status" className="mb-4 rounded-lg bg-green-50 p-3 text-sm text-green-800">The account operation completed.</p>}

    <section className="card mb-8 p-6">
      <h2 className="text-lg font-semibold">Create staff account</h2>
      <p className="mt-1 text-sm text-slate-500">The new user must change the temporary password at first sign-in and within 24 hours. Share it through a separate trusted channel.</p>
      <form action={createStaff} className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Field label="Name" name="displayName" required maxLength={100} />
        <Field label="Email" name="email" type="email" required maxLength={254} />
        <RoleSelect />
        <ProviderSelect providers={activeProviders} />
        <Field label="Temporary password (12+ characters)" name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" />
        <div className="flex items-end"><button className="rounded-lg bg-teal px-5 py-3 font-semibold text-white">Create account</button></div>
      </form>
    </section>

    <section className="space-y-4">
      <h2 className="text-xl font-semibold">Staff directory <span className="text-sm font-normal text-slate-500">({users.length})</span></h2>
      {users.map((member) => <article key={member.id} className="card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-semibold">{member.displayName}</h3><p className="text-sm text-slate-500">{member.email}</p></div><span className={`rounded-full px-3 py-1 text-xs font-semibold ${member.active ? "bg-green-100 text-green-800" : "bg-slate-100 text-slate-600"}`}>{member.active ? "Active" : "Deactivated"}</span></div>
        <form action={updateStaff} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <input type="hidden" name="userId" value={member.id} />
          <Field label="Name" name="displayName" required maxLength={100} defaultValue={member.displayName} />
          <Field label="Email" name="email" type="email" required maxLength={254} defaultValue={member.email} />
          <RoleSelect defaultValue={member.role} />
          <ProviderSelect providers={providersForEditing} defaultValue={member.providerId ?? ""} />
          <label className="block text-sm font-medium">Status<select name="active" defaultValue={String(member.active)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5"><option value="true">Active</option><option value="false">Deactivated</option></select></label>
          <div className="sm:col-span-2 xl:col-span-5"><button className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold">Save account</button></div>
        </form>
        <form action={resetStaffPassword} className="mt-4 flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4">
          <input type="hidden" name="userId" value={member.id} />
          <Field label="Set temporary password (expires in 24 hours)" name="temporaryPassword" type="password" required minLength={12} maxLength={128} autoComplete="new-password" />
          <button className="rounded-lg border border-amber-500 px-4 py-2 text-sm font-semibold text-amber-900">Reset password</button>
        </form>
      </article>)}
    </section>
  </AppShell>;
}

function Field({ label, name, type = "text", ...props }: React.InputHTMLAttributes<HTMLInputElement> & { label: string; name: string }) {
  return <label className="block text-sm font-medium">{label}<input name={name} type={type} className="mt-1 w-full rounded-lg border border-slate-300 p-2.5" {...props} /></label>;
}

function RoleSelect({ defaultValue = "RECEPTIONIST" }: { defaultValue?: string }) {
  return <label className="block text-sm font-medium">Role<select name="role" defaultValue={defaultValue} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5">{roles.map((role) => <option key={role} value={role}>{role.replaceAll("_", " ")}</option>)}</select></label>;
}

function ProviderSelect({ providers, defaultValue = "" }: { providers: Array<{ id: string; displayName: string; active: boolean }>; defaultValue?: string }) {
  return <label className="block text-sm font-medium">Linked provider<select name="providerId" defaultValue={defaultValue} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5"><option value="">Not linked</option>{providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.displayName}{provider.active ? "" : " (inactive — retained)"}</option>)}</select><span className="mt-1 block text-xs text-slate-500">Required for PROVIDER users. A linked inactive profile may be retained for editing or deactivation, but the account cannot be reactivated until its provider profile is active.</span></label>;
}
