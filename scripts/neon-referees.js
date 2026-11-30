// إدخال تكليفات الحكام من الكشوف على قاعدة Neon — check: فحص فقط، apply: تنفيذ
// الملف: أحدث data/import/referees-*.json — لا يكرر حكمًا ولا تعيينًا، ولا يغيّر بيانات الحكام الموجودين
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { spawnSync } = require("child_process");
const root = path.resolve(__dirname, "..");
const mode = process.argv[2] === "apply" ? "apply" : "check";
const file = path.join(root, "neon-url.txt");
if (!fs.existsSync(file)) { console.log("neon-url.txt not found"); process.exit(1); }
const dir = path.join(root, "data", "import");
const pick = process.argv[3] || fs.readdirSync(dir).filter((f) => /^referees-.*\.json$/.test(f)).sort((a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs)[0];
if (!pick || !/^[\w.-]+\.json$/.test(pick) || !fs.existsSync(path.join(dir, pick))) { console.log("missing data/import/referees-*.json"); process.exit(1); }
console.log("File: data/import/" + pick);
const url = fs.readFileSync(file, "utf8").trim().replace(/&?channel_binding=require/, "").replace("-pooler.", ".");
const env = { ...process.env, DATABASE_URL: url, DIRECT_URL: url, DATABASE_SSL: "true" };
const run = () => spawnSync(`npx tsx --require ./scripts/no-server-only.cjs src/db/import-referees.ts ${mode} data/import/${pick} data/referees-report.txt`, { cwd: root, env, stdio: "inherit", shell: true }).status === 0;
const ok = () => fs.writeFileSync(path.join(root, "data", `referees-${mode}.ok`), new Date().toISOString());
if (mode === "check") { if (!run()) { console.log("FAILED"); process.exit(1); } ok(); console.log("\nDone (nothing changed). Report: data\\referees-report.txt"); }
else {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question(`Add referees and match assignments from ${pick}? Type yes: `, (a) => {
    rl.close();
    if (!["yes", "نعم"].includes(a.trim().toLowerCase())) { console.log("Cancelled - nothing changed"); return; }
    if (!run()) { console.log("FAILED"); process.exit(1); }
    ok(); console.log("\nDone. Report: data\\referees-report.txt");
  });
}
