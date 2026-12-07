// تقرير حالة من قاعدة Neon (قراءة فقط): آخر أسبوع أُدخل وآخر القرارات
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const root = path.resolve(__dirname, "..");
const file = path.join(root, "neon-url.txt");
if (!fs.existsSync(file)) { console.log("neon-url.txt not found"); process.exit(1); }
const url = fs.readFileSync(file, "utf8").trim().replace(/&?channel_binding=require/, "").replace("-pooler.", ".");
const env = { ...process.env, DATABASE_URL: url, DIRECT_URL: url, DATABASE_SSL: "true" };
const ok = spawnSync("npx tsx --require ./scripts/no-server-only.cjs src/db/status-report.ts data/status-report.txt", { cwd: root, env, stdio: "inherit", shell: true }).status === 0;
if (!ok) { console.log("FAILED"); process.exit(1); }
fs.writeFileSync(path.join(root, "data", "status.ok"), new Date().toISOString());
console.log("\nDone (nothing changed). Report: data\\status-report.txt");
