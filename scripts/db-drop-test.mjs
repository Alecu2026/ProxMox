// Șterge baza de TEST "pvmon_test_db" (folosită doar la teste). Refuză să ruleze pe orice altă bază.
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());
const url = process.env.DATABASE_URL ?? "";
const dbName = new URL(url.replace("mongodb+srv://", "https://").replace("mongodb://", "https://")).pathname.slice(1);
if (dbName !== "pvmon_test_db") {
  console.error(`Refuz: baza curentă este "${dbName}", nu "pvmon_test_db". Rulează cu DATABASE_URL către baza de test.`);
  process.exit(1);
}
const { PrismaClient } = await import("@prisma/client");
const db = new PrismaClient();
await db.$runCommandRaw({ dropDatabase: 1 });
console.log('baza de test "pvmon_test_db" a fost ștearsă');
await db.$disconnect();
