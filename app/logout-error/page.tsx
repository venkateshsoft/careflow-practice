import { signOut } from "@/app/actions";

export const dynamic = "force-dynamic";

export default function LogoutErrorPage() {
  return <main className="grid min-h-screen place-items-center px-6">
    <section className="card w-full max-w-lg p-8">
      <h1 className="text-2xl font-semibold">Sign out could not be confirmed</h1>
      <p className="mt-3 text-sm text-slate-600">The server could not revoke this session. Your session may still be active. Retry sign out when the service is available.</p>
      <form action={signOut} className="mt-6"><button className="rounded-lg bg-teal px-4 py-3 font-semibold text-white">Retry sign out</button></form>
    </section>
  </main>;
}
