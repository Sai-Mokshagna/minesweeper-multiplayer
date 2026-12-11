import Link from "next/link";

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-[#1b2025] text-slate-100 p-6 sm:p-10 flex justify-center">
      <div className="max-w-2xl w-full space-y-5 bg-[#232930] border border-[#343d46] rounded-xl p-6 sm:p-8">
        <h1 className="text-2xl font-extrabold">
          Privacy Policy — Minesweeper Multiplayer
        </h1>
        <p className="text-sm text-slate-300">
          Minesweeper Multiplayer uses Google Sign-In or optional Guest mode to
          identify players in multiplayer rooms, manage your friends list, and
          deliver in-app room invitations.
        </p>
        <section className="space-y-2 text-sm text-slate-300">
          <h2 className="font-bold text-white">Information We Use</h2>
          <ul className="list-disc pl-5 space-y-1">
            <li>
              <strong>Google Sign-In:</strong> Your Google name, email address,
              and profile picture (provided by Google OAuth when you sign in).
            </li>
            <li>
              <strong>Guest mode:</strong> Your chosen guest display name and
              identifier are saved locally in your browser&apos;s{" "}
              <code>localStorage</code> and scoped on the server into an
              isolated guest namespace (<code>guest:&lt;handle&gt;@local.guest</code>)
              so guests cannot impersonate Google-authenticated accounts.
            </li>
            <li>
              <strong>Presence &amp; social data:</strong> Your friends list,
              online status (via 5-second presence polling updating{" "}
              <code>lastSeen</code>), current room presence, and active room
              invites.
            </li>
            <li>
              <strong>Storage:</strong> Social data is persisted in Upstash
              Redis when configured, or falls back to ephemeral in-memory server
              storage when Redis environment variables are not configured.
            </li>
          </ul>
        </section>
        <section className="space-y-2 text-sm text-slate-300">
          <h2 className="font-bold text-white">Contact</h2>
          <p>
            For questions or data removal requests, contact{" "}
            <a
              href="mailto:saimok2007@gmail.com"
              className="text-sky-400 underline"
            >
              saimok2007@gmail.com
            </a>
            .
          </p>
        </section>
        <div className="pt-2">
          <Link
            href="/"
            className="inline-block px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold"
          >
            Back to Minesweeper Multiplayer
          </Link>
        </div>
      </div>
    </main>
  );
}
