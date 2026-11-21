// Rulează Prisma CLI cu variabilele din .env.local (Prisma citește implicit doar .env).
//   node scripts/prisma.mjs generate | db push | studio ...
import { spawnSync } from "node:child_process";
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());
const r = spawnSync("npx", ["prisma", ...process.argv.slice(2)], { stdio: "inherit", shell: true, env: process.env });
process.exit(r.status ?? 1);
