// Doar citire: listează colecțiile din baza de date și numărul de documente din colecțiile aplicației.
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());
const { PrismaClient } = await import("@prisma/client");
const db = new PrismaClient();
const r = await db.$runCommandRaw({ listCollections: 1, nameOnly: true });
const names = r.cursor.firstBatch.map((c) => c.name).sort();
console.log("colecții în bază:", names.length ? names.join(", ") : "(niciuna)");
const counts = { pvmon_users: db.pvUser, pvmon_events: db.pvEvent, pvmon_incidents: db.pvIncident, pvmon_meta: db.pvMeta, pvmon_settings: db.pvSettings };
for (const [n, m] of Object.entries(counts)) if (names.includes(n)) console.log(n.padEnd(18), await m.count());
await db.$disconnect();
