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
