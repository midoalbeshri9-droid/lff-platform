// النسخة التجريبية (المحاكاة): تُنشئ قاعدة مستقلة باسم lff_demo داخل مشروع Neon نفسه وتملؤها ببيانات وهمية
//   setup: إنشاء القاعدة (إن لم توجد) + الهيكل + البيانات الوهمية
//   reset: مسح القاعدة التجريبية فقط وإعادة تهيئتها من جديد
// لا تلمس قاعدة الاتحاد الحقيقية أبدًا: كل الكتابة على lff_demo، والبيانات ترفض أي قاعدة لا يحوي اسمها demo
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const readline = require("readline");
const { spawnSync } = require("child_process");
const root = path.resolve(__dirname, "..");
const mode = process.argv[2] === "reset" ? "reset" : "setup";
const file = path.join(root, "neon-url.txt");
if (!fs.existsSync(file)) { console.log("neon-url.txt not found"); process.exit(1); }
const main = fs.readFileSync(file, "utf8").trim().replace(/&?channel_binding=require/, "");
const u = new URL(main);
const realDb = u.pathname.slice(1);
if (realDb === "lff_demo") { console.log("neon-url.txt already points to lff_demo - stop"); process.exit(1); }
const demo = new URL(main); demo.pathname = "/lff_demo";
const direct = (x) => x.toString().replace("-pooler.", ".");
const env = { ...process.env, DATABASE_URL: direct(demo), DIRECT_URL: direct(demo), DATABASE_SSL: "true", SEED_DEMO: "" };

async function main_() {
  const { Client } = require("pg");
  // 1) إنشاء القاعدة التجريبية (داخل نفس مشروع Neon)
  const c = new Client({ connectionString: direct(u), ssl: { rejectUnauthorized: false } });
  await c.connect();
  const ex = await c.query("select 1 from pg_database where datname = 'lff_demo'");
  if (!ex.rowCount) { await c.query("create database lff_demo"); console.log("[1/3] Created database lff_demo"); }
  else console.log("[1/3] Database lff_demo exists");
  await c.end();
  if (mode === "reset") {
    const d = new Client({ connectionString: direct(demo), ssl: { rejectUnauthorized: false } });
    await d.connect();
    const [{ current_database: name }] = (await d.query("select current_database()")).rows;
    if (name !== "lff_demo") { console.log("Safety stop: not lff_demo"); process.exit(1); }
    await d.query("drop schema public cascade; create schema public;");
    await d.end();
    console.log("      Demo database wiped (lff_demo only)");
  }
  const run = (label, cmd) => {
    console.log(label);
    if (spawnSync(cmd, { cwd: root, env, stdio: "inherit", shell: true }).status !== 0) { console.log("FAILED: " + label); process.exit(1); }
  };
  run("[2/3] Schema ...", "npx drizzle-kit push --force");
  run("[3/3] Demo data ...", "npx tsx --require ./scripts/no-server-only.cjs src/db/demo-seed.ts");
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", "demo.ok"), new Date().toISOString());
  const out = path.join(root, "data", "demo-vercel.txt");
  if (!fs.existsSync(out)) {
    fs.writeFileSync(out, [
      "Environment Variables for the Vercel project lff-demo (copy each name and value):",
      "Do NOT send this file to anyone - it contains the demo database password.",
      "",
      "DATABASE_URL", demo.toString(), "",
      "DATABASE_SSL", "true", "",
      "DEMO_MODE", "1", "",
      "AUTH_SECRET", crypto.randomBytes(32).toString("hex"), "",
    ].join("\r\n"));
  }
  console.log("\nDone. Demo is ready. Vercel settings: data\\demo-vercel.txt");
}
const go = () => main_().catch((e) => { console.log("FAILED: " + e.message); process.exit(1); });
if (mode === "reset") {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question("Wipe the DEMO database (lff_demo) and rebuild it? The real federation database is not touched. Type yes: ", (a) => {
    rl.close();
    if (!["yes", "نعم"].includes(a.trim().toLowerCase())) { console.log("Cancelled"); return; }
    go();
  });
} else go();
