"use server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { dataNotes } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { attempt, int, str, req, UserError } from "@/lib/util";

const canScope = (u: { can: (p: string) => boolean }, scope: string) => (scope === "REG" ? u.can("reg.view") : scope === "REF" ? u.can("ref.view") : u.can("comp.view"));

export async function addNote(f: FormData) {
  const u = await requireUser();
  const scope = (["COMP", "REF"] as const).find((x) => x === str(f, "scope")) ?? "REG";
  await attempt(`/data-notes?tab=${scope}`, async () => {
    if (!canScope(u, scope)) throw new UserError("غير مصرح");
    const link = str(f, "link");
    if (link && !/^\/(?!\/)/.test(link)) throw new UserError("الرابط يجب أن يكون من داخل المنظومة (يبدأ بـ /)");
    await db.insert(dataNotes).values({ scope, title: req(f, "title", "عنوان الملاحظة"), body: str(f, "body"), link, createdBy: u.fullName, source: "ملاحظة يدوية" });
    return "أُضيفت الملاحظة";
  });
}

export async function resolveNote(f: FormData) {
  const u = await requireUser();
  const id = int(f, "id")!;
  const [n] = await db.select().from(dataNotes).where(eq(dataNotes.id, id));
  await attempt(`/data-notes?tab=${n?.scope ?? "REG"}`, async () => {
    if (!n || !canScope(u, n.scope)) throw new UserError("غير مصرح");
    if (!(n.scope === "REG" ? u.can("reg.edit") : n.scope === "REF" ? u.can("ref.manage") : u.can("comp.manage")) && n.createdBy !== u.fullName) throw new UserError("إغلاق الملاحظة لموظفي اللجنة المختصة");
    await db.update(dataNotes).set({ status: "RESOLVED", resolvedBy: u.fullName, resolvedAt: new Date(), resolveNote: str(f, "note") })
      .where(and(eq(dataNotes.id, id), eq(dataNotes.status, "OPEN")));
    return "أُغلقت الملاحظة ✓";
  });
}

export async function reopenNote(f: FormData) {
  const u = await requireUser();
  const id = int(f, "id")!;
  const [n] = await db.select().from(dataNotes).where(eq(dataNotes.id, id));
  await attempt(`/data-notes?tab=${n?.scope ?? "REG"}&closed=1`, async () => {
    if (!n || !canScope(u, n.scope)) throw new UserError("غير مصرح");
    await db.update(dataNotes).set({ status: "OPEN", resolvedBy: null, resolvedAt: null, resolveNote: null }).where(eq(dataNotes.id, id));
    return "أُعيد فتح الملاحظة";
  });
}
