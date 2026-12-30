import "server-only";
import { notifyPush } from "./push";
import { SEV_RANK, type LogEvent, type Severity } from "./types";

/**
 * Notificări externe (când pagina nu e deschisă). Opțional, din variabile de mediu:
 *  ALERT_WEBHOOK_URL            — POST JSON {text, content, event} (compatibil Slack/Discord/generic)
 *  TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID
 *  NOTIFY_MIN_LEVEL             — info|warning|error|critical (implicit: error)
 */
const ICON: Record<Severity, string> = { info: "ℹ️", warning: "⚠️", error: "🟠", critical: "🔴" };

export function notifyExternal(ev: LogEvent, importantResolved = false): void {
  notifyPush(ev, importantResolved);
  const webhook = process.env.ALERT_WEBHOOK_URL;
  const tgToken = process.env.TELEGRAM_BOT_TOKEN;
  const tgChat = process.env.TELEGRAM_CHAT_ID;
  if (!webhook && !(tgToken && tgChat)) return;

  const min = (process.env.NOTIFY_MIN_LEVEL as Severity) in SEV_RANK ? (process.env.NOTIFY_MIN_LEVEL as Severity) : "error";
  const isResolved = ev.type === "resolved";
  if (isResolved ? !importantResolved : SEV_RANK[ev.severity] < SEV_RANK[min]) return;

  const text = `${isResolved ? "✅" : ICON[ev.severity]} [${isResolved ? "REZOLVAT" : ev.severity.toUpperCase()}] ${ev.entityName}: ${ev.message}`;
  const post = (url: string, body: unknown) =>
    fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }).catch((e) =>
      console.error("[pvmon] notificare eșuată:", (e as Error).message),
    );
  if (webhook) void post(webhook, { text, content: text, event: ev });
  if (tgToken && tgChat) void post(`https://api.telegram.org/bot${tgToken}/sendMessage`, { chat_id: tgChat, text });
}
