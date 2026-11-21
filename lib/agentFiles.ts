import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { MAINTENANCE } from "./maintenance";

// fișierele agentului stau în proiect (agent/); se citesc la cerere, deci modificările se văd fără rebuild
const read = (name: string) => readFile(path.join(process.cwd(), "agent", name), "utf8");

/** Agentul cu catalogul de comenzi permise (generat din lib/maintenance.ts) — agentul rulează doar ce e în catalog. */
export async function renderAgentScript(): Promise<string> {
  const catalog = MAINTENANCE.map((m) => `${m.key}\t${m.command}`).join("\n");
  const src = await read("pvmon-agent.sh");
  return src.replace("@@CATALOG@@", () => catalog); // funcție: evită interpretarea lui $ din comenzi
}

/**
 * Scriptul UNIC pentru o mașină: agentul e inclus în el, plus adresa dashboard-ului și codul de unică folosință.
 * Se poate copia pe mașină și rula (`sudo bash fișier.sh`) sau rula direct cu curl | bash.
 */
export async function renderInstaller(server: string, code: string): Promise<string> {
  const [tpl, agent] = await Promise.all([read("install-agent.sh"), renderAgentScript()]);
  return tpl.replace("@@AGENT@@", () => agent).split("@@SERVER@@").join(server).split("@@CODE@@").join(code);
}
