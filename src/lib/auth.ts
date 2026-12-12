import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { randomBytes } from "crypto";
import { redirect } from "next/navigation";
import { SignJWT, jwtVerify } from "jose";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { users, rolePermissions, clubs, officials, userSessions, type Role } from "@/db/schema";
import { required2faRoles } from "./totp";
import { DEFAULT_PERMISSIONS, isClubRole, isOfficialRole, SCOPEABLE, DIVISION_ROLES } from "./permissions";

export const SESSION_COOKIE = "lff_session";
const SESSION_HOURS = 12;

function secret() {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) throw new Error("AUTH_SECRET غير مضبوط (32 حرفًا على الأقل)");
  return new TextEncoder().encode(s);
}

const DEVICE_COOKIE = "lff_dev";

/**
 * ينشئ جلسة دخول: سجل في user_sessions (الجهاز، العنوان) + رمز الجلسة في الكوكي.
 * newDevice = أول دخول لهذا المستخدم من هذا المتصفح (وليس أول دخول له إطلاقًا)
 */
export async function createSession(userId: number, version: number, via = "PASSWORD"): Promise<{ sid: string; newDevice: boolean }> {
  const jar = await cookies();
  const h = await headers();
  const ip = (h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",")[0] || "").trim().slice(0, 64) || null;
  const ua = (h.get("user-agent") ?? "").slice(0, 300) || null;
  const country = (h.get("x-vercel-ip-country") ?? "").slice(0, 4).toUpperCase() || null;
  let dev = jar.get(DEVICE_COOKIE)?.value;
  if (!dev || !/^[A-Za-z0-9_-]{16,64}$/.test(dev)) dev = randomBytes(18).toString("base64url");
  jar.set(DEVICE_COOKIE, dev, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 2 * 365 * 86400 });
  const prev = await db.select({ d: userSessions.deviceId }).from(userSessions).where(eq(userSessions.userId, userId)).limit(500);
  const newDevice = prev.length > 0 && !prev.some((p) => p.d === dev);
  const sid = randomBytes(18).toString("base64url");
  await db.insert(userSessions).values({ id: sid, userId, ip, country, userAgent: ua, deviceId: dev, via, version });
  await signSession(userId, version, sid);
  return { sid, newDevice };
}

/** يكتب رمز الجلسة في الكوكي (يُستخدم أيضًا لإبقاء الجلسة الحالية بعد إنهاء الجلسات الأخرى) */
export async function signSession(userId: number, version: number, sid: string) {
  const token = await new SignJWT({ uid: userId, v: version, sid })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_HOURS}h`)
    .sign(secret());
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_HOURS * 3600,
  });
}

/** معرّف الجلسة الحالية (من الرمز) */
export async function currentSid(): Promise<string | null> {
  const t = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!t) return null;
  try { const { payload } = await jwtVerify(t, secret()); return typeof payload.sid === "string" ? payload.sid : null; } catch { return null; }
}

/** مرحلة الدخول الوسطى: كلمة المرور صحيحة وبانتظار رمز التحقق بخطوتين (5 دقائق) */
const PENDING_COOKIE = "lff_2fa";
export async function createPending2fa(userId: number, version: number, next: string) {
  const token = await new SignJWT({ uid: userId, v: version, p: "2fa", n: next }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("5m").sign(secret());
  (await cookies()).set(PENDING_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/login", maxAge: 300 });
}
export async function readPending2fa(): Promise<{ uid: number; v: number; next: string } | null> {
  const t = (await cookies()).get(PENDING_COOKIE)?.value;
  if (!t) return null;
  try {
    const { payload } = await jwtVerify(t, secret());
    if (payload.p !== "2fa") return null;
    return { uid: Number(payload.uid), v: Number(payload.v), next: String(payload.n ?? "") };
  } catch { return null; }
}
export async function clearPending2fa() {
  (await cookies()).set(PENDING_COOKIE, "", { path: "/login", maxAge: 0 });
}

export async function destroySession() {
  const sid = await currentSid();
  if (sid) await db.update(userSessions).set({ revokedAt: new Date() }).where(and(eq(userSessions.id, sid), isNull(userSessions.revokedAt)));
  (await cookies()).delete(SESSION_COOKIE);
}

export type CurrentUser = {
  id: number;
  username: string;
  fullName: string;
  role: Role;
  clubId: number | null;
  clubName: string | null;
  officialId: number | null;
  officialType: string | null;
  /** مستخدم محصور في درجة (مدير/موظف درجة): لا يرى ولا يدير إلا ما يخصها */
  divisionId: number | null;
  mustChangePassword: boolean;
  /** دوره ملزم بالتحقق بخطوتين ولم يفعّله بعد */
  needs2fa: boolean;
  totpEnabled: boolean;
  perms: Set<string>;
  isClub: boolean;
  isOfficial: boolean;
  can: (p: string) => boolean;
  canAny: (...p: string[]) => boolean;
};

export const getPermissionsFor = cache(async (role: Role): Promise<Set<string>> => {
  const rows = await db.select().from(rolePermissions).where(eq(rolePermissions.role, role));
  // إن لم تُضبط المصفوفة لهذا الدور بعد، تُستخدم الافتراضية
  if (rows.length === 0) return new Set(DEFAULT_PERMISSIONS[role] ?? []);
  return new Set(rows.map((r) => r.permission));
});

export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  let uid: number, v: number, sid: string | null;
  try {
    const { payload } = await jwtVerify(token, secret());
    uid = Number(payload.uid);
    v = Number(payload.v);
    sid = typeof payload.sid === "string" ? payload.sid : null;
  } catch {
    return null;
  }
  const [row] = await db
    .select({
      u: users,
      clubName: clubs.name,
      officialType: officials.type,
      s: userSessions,
    })
    .from(users)
    .leftJoin(clubs, eq(users.clubId, clubs.id))
    .leftJoin(officials, eq(users.officialId, officials.id))
    .leftJoin(userSessions, and(eq(userSessions.id, sid ?? ""), eq(userSessions.userId, users.id)))
    .where(eq(users.id, uid))
    .limit(1);
  if (!row || !row.u.isActive || row.u.sessionVersion !== v) return null;
  // جلسة أنهاها المستخدم أو المدير من صفحة الأجهزة (الرموز القديمة بلا معرّف جلسة تنتهي وحدها خلال 12 ساعة)
  if (sid && (!row.s || row.s.revokedAt)) return null;
  // جلسة حساب اتحادي تُستعمل من خارج ليبيا (جلسة مسروقة غالبًا): تُنهى فورًا ويُنبَّه المدير
  if (row.s) {
    const { foreignSessionGuard } = await import("./security");
    if (await foreignSessionGuard(row.u, row.s.id)) return null;
  }
  if (row.s && Date.now() - row.s.lastSeenAt.getTime() > 5 * 60000) await db.update(userSessions).set({ lastSeenAt: new Date() }).where(eq(userSessions.id, row.s.id));
  const u = row.u;
  // موظف الدرجة الذي حدد له مدير الدرجة صلاحيات خاصة: تحل محل صلاحيات دوره
  const base = u.role === "DIV_STAFF" && u.customPerms ? new Set(u.customPerms) : await getPermissionsFor(u.role);
  // المستخدم المحصور في درجة يفقد كل صلاحية غير قابلة للحصر
  const scoped = !!u.divisionId && !isClubRole(u.role) && !isOfficialRole(u.role) && u.role !== "ADMIN";
  // دور الدرجة بلا درجة محددة لا يملك أي صلاحية (حماية من الخطأ في الإعداد)
  const perms = DIVISION_ROLES.includes(u.role) && !u.divisionId ? new Set<string>() : scoped ? new Set([...base].filter((p) => SCOPEABLE.has(p))) : new Set(base);
  if (u.role === "ADMIN") {
    // مدير المنظومة لا يفقد صلاحيات الإدارة أبدًا
    ["admin.users", "admin.permissions"].forEach((p) => perms.add(p));
  }
  return {
    id: u.id,
    username: u.username,
    fullName: u.fullName,
    role: u.role,
    clubId: u.clubId,
    clubName: row.clubName,
    officialId: u.officialId,
    officialType: row.officialType,
    divisionId: scoped ? u.divisionId : null,
    mustChangePassword: u.mustChangePassword,
    needs2fa: !u.totpEnabled && (await required2faRoles()).includes(u.role),
    totpEnabled: u.totpEnabled,
    perms,
    isClub: isClubRole(u.role),
    isOfficial: isOfficialRole(u.role),
    can: (p) => perms.has(p),
    canAny: (...ps) => ps.some((p) => perms.has(p)),
  };
});

/** يتطلب مستخدمًا مسجلًا؛ وإن أُعطيت صلاحيات فيكفي امتلاك إحداها */
export async function requireUser(...anyOf: string[]): Promise<CurrentUser> {
  const u = await getCurrentUser();
  if (!u) redirect("/login");
  if (anyOf.length && !u.canAny(...anyOf)) redirect("/denied");
  return u;
}

/** حساب نادٍ مرتبط بنادٍ فعلي */
export async function requireClubUser(...anyOf: string[]) {
  const u = await requireUser(...anyOf);
  if (!u.isClub || !u.clubId) redirect("/denied");
  return u as CurrentUser & { clubId: number; clubName: string };
}

/** حساب حكم أو مراقب مرتبط بسجل في لجنة الحكام */
export async function requireOfficialUser() {
  const u = await requireUser("portal.referee", "portal.observer");
  if (!u.officialId) redirect("/denied");
  return u as CurrentUser & { officialId: number };
}

export function homeFor(u: Pick<CurrentUser, "isClub" | "isOfficial" | "mustChangePassword">) {
  if (u.mustChangePassword) return "/profile?mustchange=1";
  if (u.isClub) return "/club";
  if (u.isOfficial) return "/portal";
  return "/dashboard";
}
