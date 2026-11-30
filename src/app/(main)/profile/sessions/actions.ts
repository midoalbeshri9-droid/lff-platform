"use server";
import { and, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { users, userSessions } from "@/db/schema";
import { requireUser, currentSid, signSession } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { attempt, UserError, str } from "@/lib/util";

/** إنهاء جلسة واحدة من جلساتي */
export async function revokeMySession(f: FormData) {
  const u = await requireUser();
  const id = str(f, "id") ?? "";
  await attempt("/profile/sessions", async () => {
    if (id === (await currentSid())) throw new UserError("هذه جلستك الحالية — استخدم «تسجيل الخروج»");
    const r = await db.update(userSessions).set({ revokedAt: new Date() }).where(and(eq(userSessions.id, id), eq(userSessions.userId, u.id), isNull(userSessions.revokedAt))).returning();
    if (!r.length) throw new UserError("الجلسة غير موجودة أو منتهية");
    await audit(u, "إنهاء جلسة على جهاز آخر", "User", u.id);
    return "تم إنهاء الجلسة — سيُطلب الدخول من جديد على ذلك الجهاز";
  });
}

/** تسجيل الخروج من كل الأجهزة الأخرى (تبقى الجلسة الحالية) */
export async function revokeOtherSessions() {
  const u = await requireUser();
  await attempt("/profile/sessions", async () => {
    const sid = await currentSid();
    const [row] = await db.select({ v: users.sessionVersion }).from(users).where(eq(users.id, u.id));
    const v = row.v + 1;
    // رفع نسخة الجلسات يبطل كل الرموز القديمة (حتى ما أُنشئ قبل سجل الجلسات)
    await db.update(users).set({ sessionVersion: v }).where(eq(users.id, u.id));
    await db.update(userSessions).set({ revokedAt: new Date() }).where(and(eq(userSessions.userId, u.id), isNull(userSessions.revokedAt), sid ? ne(userSessions.id, sid) : undefined));
    if (sid) { await db.update(userSessions).set({ version: v }).where(eq(userSessions.id, sid)); await signSession(u.id, v, sid); }
    await audit(u, "تسجيل الخروج من كل الأجهزة الأخرى", "User", u.id);
    return "تم تسجيل الخروج من كل الأجهزة الأخرى";
  });
}
