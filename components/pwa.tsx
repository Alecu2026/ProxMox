"use client";

import { useEffect, useSyncExternalStore } from "react";

/* ───────────────────────── instalare (PWA) ───────────────────────── */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

// Chrome/Edge/Android trimit „beforeinstallprompt” o singură dată, devreme: îl reținem ca să-l putem folosi la apăsarea butonului.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    emit();
  });
}

const subscribe = (cb: () => void) => {
  subs.add(cb);
  const mq = window.matchMedia("(display-mode: standalone)");
  mq.addEventListener("change", cb);
  return () => {
    subs.delete(cb);
    mq.removeEventListener("change", cb);
  };
};

export const isIOS = () => typeof navigator !== "undefined" && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
/** Aplicația rulează deja instalată (fără bara browserului)? */
export const isStandalone = () =>
  typeof window !== "undefined" && (window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

export function useInstall() {
  const canPrompt = useSyncExternalStore(subscribe, () => deferred !== null, () => false);
  const standalone = useSyncExternalStore(subscribe, isStandalone, () => false);
  return { canPrompt, standalone };
}

/** Deschide fereastra de instalare a browserului. Întoarce un text de arătat utilizatorului dacă instalarea trebuie făcută manual. */
export async function promptInstall(): Promise<{ text: string; kind: "ok" | "error" }> {
  if (deferred) {
    const e = deferred;
    deferred = null;
    emit();
    await e.prompt();
    const { outcome } = await e.userChoice;
    return outcome === "accepted" ? { text: "Se instalează aplicația…", kind: "ok" } : { text: "Instalarea a fost anulată.", kind: "ok" };
  }
  if (isIOS()) return { text: "Pe iPhone/iPad: apasă butonul Distribuie din Safari, apoi „Adaugă pe ecranul principal”.", kind: "ok" };
  return { text: "Deschide meniul browserului (⋮) și alege „Instalează aplicația” sau „Adaugă pe ecranul principal”.", kind: "ok" };
}

/** Înregistrează service worker-ul (doar în producție: în dezvoltare ar servi fișiere vechi din cache). */
export function PwaRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    const reg = () => void navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {});
    if (document.readyState === "complete") reg();
    else window.addEventListener("load", reg, { once: true });
  }, []);
  return null;
}

/* ───────────────────────── notificări de sistem ───────────────────────── */

export type NotifSupport = "ok" | "needs-install" | "insecure" | "unsupported";

/**
 * Ce poate face acest dispozitiv:
 *  - iPhone/iPad: notificările există doar în aplicația adăugată pe ecranul principal (iOS 16.4+), nu în tab-ul Safari;
 *  - fără HTTPS (altceva decât localhost) browserele blochează notificările și service worker-ul.
 */
export function notifSupport(): NotifSupport {
  if (typeof window === "undefined") return "unsupported";
  if (isIOS() && !isStandalone()) return "needs-install";
  if (!window.isSecureContext) return "insecure";
  return "Notification" in window && "serviceWorker" in navigator ? "ok" : "unsupported";
}

const permSubscribe = (cb: () => void) => {
  let status: PermissionStatus | null = null;
  let dead = false;
  navigator.permissions
    ?.query({ name: "notifications" as PermissionName })
    .then((s) => {
      if (dead) return;
      status = s;
      s.addEventListener("change", cb);
    })
    .catch(() => {});
  return () => {
    dead = true;
    status?.removeEventListener("change", cb);
  };
};
/** Permisiunea curentă de notificări; se actualizează singură când o schimbi din setările browserului. */
export const useNotifPermission = (): NotificationPermission | "unsupported" =>
  useSyncExternalStore(
    permSubscribe,
    () => (typeof Notification === "undefined" ? "unsupported" : Notification.permission),
    () => "default",
  );

/**
 * Arată o notificare de sistem. Pe telefon și în aplicația instalată merge DOAR prin service worker;
 * dacă acesta nu e activ (ex. mediul de dezvoltare), încercăm varianta clasică.
 */
export async function showSystemNotification(title: string, body: string, opts: { tag?: string; url?: string } = {}): Promise<boolean> {
  try {
    const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    if (reg?.active) {
      await reg.showNotification(title, { body, tag: opts.tag, icon: "/icons/icon-192.png", badge: "/icons/badge-96.png", data: { url: opts.url ?? "/" } });
      return true;
    }
  } catch {
    /* trecem la varianta clasică */
  }
  try {
    new Notification(title, { body, tag: opts.tag, icon: "/icons/icon-192.png" });
    return true;
  } catch {
    return false;
  }
}

/* ── Web Push: notificări și cu aplicația închisă ── */

const pushRegistration = async () => ("serviceWorker" in navigator && "PushManager" in window ? await navigator.serviceWorker.getRegistration() : undefined);
const b64ToBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export async function hasPush(): Promise<boolean> {
  try {
    return !!(await (await pushRegistration())?.pushManager.getSubscription());
  } catch {
    return false;
  }
}

/** Abonează dispozitivul la notificările trimise de server. false = indisponibil (rămân cele din pagina deschisă). */
export async function subscribePush(test = false): Promise<boolean> {
  try {
    const reg = await pushRegistration();
    if (!reg) return false;
    const { publicKey } = (await (await fetch("/api/push", { cache: "no-store" })).json()) as { publicKey: string | null };
    if (!publicKey) return false;
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) }));
    const res = await fetch("/api/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subscription: sub.toJSON(), test }) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function unsubscribePush(): Promise<void> {
  try {
    const sub = await (await pushRegistration())?.pushManager.getSubscription();
    if (!sub) return;
    await fetch("/api/push", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
    await sub.unsubscribe();
  } catch {
    /* la următoarea trimitere serverul șterge abonamentele moarte */
  }
}
