import { isAdminBootstrapAvailable } from "@/lib/admin-bootstrap";
import { setFirstAdminCredential } from "./actions";

export const dynamic = "force-dynamic";

export default async function FirstAdminSetupPage({ searchParams = Promise.resolve({}) }: { searchParams?: Promise<{ error?: string }> }) {
  const [available, params] = await Promise.all([isAdminBootstrapAvailable(), searchParams]);
  return <main className="grid min-h-screen place-items-center px-6 py-10">
    <section className="card w-full max-w-xl p-8">
      <p className="text-xs font-bold uppercase tracking-widest text-teal">One-time synthetic demo setup</p>
      <h1 className="mt-3 text-2xl font-semibold">First administrator credential</h1>
      {!available ? <p className="mt-4 text-sm text-slate-600">This setup window is unavailable.</p> : <>
        <p className="mt-4 text-sm text-slate-600">This one-time setup is restricted to the seeded demo administrator. Enter the separately supplied bootstrap secret and choose a unique password. The bootstrap closes after success or when its configured expiry passes.</p>
        {params.error && <p role="alert" className="mt-4 rounded bg-red-50 p-3 text-sm text-red-800">Setup could not be completed. Verify the setup window and contact the system administrator.</p>}
        <form action={setFirstAdminCredential} className="mt-6 space-y-4">
          <label className="block text-sm font-medium">Bootstrap secret<input name="bootstrapSecret" type="password" required minLength={32} maxLength={512} autoComplete="off" className="mt-1 w-full rounded-lg border border-slate-300 p-3" /></label>
          <label className="block text-sm font-medium">Administrator password<input name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" className="mt-1 w-full rounded-lg border border-slate-300 p-3" /></label>
          <label className="block text-sm font-medium">Confirm password<input name="confirmPassword" type="password" required minLength={12} maxLength={128} autoComplete="new-password" className="mt-1 w-full rounded-lg border border-slate-300 p-3" /></label>
          <button className="rounded-lg bg-teal px-4 py-3 font-semibold text-white">Set initial credential</button>
        </form>
      </>}
    </section>
  </main>;
}
