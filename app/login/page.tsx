import type { Metadata } from "next";
import LoginForm from "@/components/LoginForm";

export const metadata: Metadata = { title: "Autentificare · Proxmox Monitor" };

export default function LoginPage() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-10">
      <div className="card anim-rise w-full max-w-[400px] p-7">
        <div className="mb-6 flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-xl bg-accent text-white" aria-hidden>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="6" rx="1.5" />
              <rect x="3" y="14" width="18" height="6" rx="1.5" />
              <path d="M7 7h.01M7 17h.01" />
            </svg>
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight">Proxmox Monitor</h1>
            <p className="text-fg3 text-[13px]">Autentifică-te pentru a continua</p>
          </div>
        </div>
        <LoginForm />
      </div>
    </main>
  );
}
