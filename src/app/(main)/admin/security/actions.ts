"use server";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { users, userSessions } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { attempt, UserError, int, str } from "@/lib/util";

/** فك قفل حساب قُفل بسبب محاولات خاطئة */
export async function unlockUser(f: FormData) {
  const u = await requireUser("admin.users");
  const id = int(f, "id")!;
  await attempt("/admin/security", async () => {
    const [t] = await db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, id)).returning();
    if (!t) throw new UserError("المستخدم غير موجود");
    await audit(u, "فك قفل حساب", "User", id, t.username);
    return `تم فك قفل حساب ${t.username}`;
  });
}

/** إنهاء كل جلسات مستخدم (على كل الأجهزة) — عند الشك في سرقة الحساب */
export async function revokeUserSessions(f: FormData) {
  const u = await requireUser("admin.users");
  const id = int(f, "id");
  const name = str(f, "username")?.toLowerCase();
  await attempt("/admin/security", async () => {
    const [t] = await db.select().from(users).where(id ? eq(users.id, id) : eq(users.username, name ?? ""));
    if (!t) throw new UserError("المستخدم غير موجود");
    if (t.id === u.id) throw new UserError("لإنهاء جلساتك استخدم صفحة «الأجهزة والجلسات» في حسابك");
    await db.update(users).set({ sessionVersion: t.sessionVersion + 1 }).where(eq(users.id, t.id));
    await db.update(userSessions).set({ revokedAt: new Date() }).where(and(eq(userSessions.userId, t.id), isNull(userSessions.revokedAt)));
    await audit(u, "إنهاء كل جلسات مستخدم", "User", t.id, t.username);
    return `تم تسجيل خروج ${t.username} من كل الأجهزة`;
  });
}

/** إعدادات الحماية: منع دخول حسابات الاتحاد من خارج ليبيا، والحسابات المستثناة (مسافرون) */
export async function saveSecSettings(f: FormData) {
  const u = await requireUser("admin.users");
  await attempt("/admin/security", async () => {
    const { settings } = await import("@/db/schema");
    const { resetSecCache } = await import("@/lib/security");
    const block = f.get("block") === "1" ? "1" : "0";
    const exempt = (str(f, "exempt") ?? "").split(/[,\s،]+/).map((x) => x.trim().toLowerCase()).filter(Boolean).join(",");
    for (const [key, value] of [["sec_block_foreign", block], ["sec_country_exempt", exempt]] as const)
      await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
    resetSecCache();
    await audit(u, "تعديل إعدادات الحماية", "Setting", null, { blockForeign: block === "1", exempt });
    return "تم حفظ إعدادات الحماية";
  });
}

/** زر الطوارئ: إخراج كل المستخدمين من كل الأجهزة ما عدا المدير الحالي */
export async function signOutEveryone(f: FormData) {
  const u = await requireUser("admin.users");
  await attempt("/admin/security", async () => {
    if (str(f, "confirm") !== "نعم") throw new UserError("اكتب «نعم» للتأكيد");
    const { ne, sql } = await import("drizzle-orm");
    const rows = await db.update(users).set({ sessionVersion: sql`${users.sessionVersion} + 1` }).where(ne(users.id, u.id)).returning({ id: users.id });
    await db.update(userSessions).set({ revokedAt: new Date() }).where(and(isNull(userSessions.revokedAt), ne(userSessions.userId, u.id)));
    await audit(u, "إخراج كل المستخدمين من كل الأجهزة (طوارئ)", "User", null, { users: rows.length });
    return `تم إخراج ${rows.length} مستخدمًا من كل الأجهزة — يدخل كل منهم من جديد بكلمة مروره`;
  });
}
