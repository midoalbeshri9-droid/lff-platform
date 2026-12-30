"use server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { matches, matchProtests } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { attempt, UserError, str, int } from "@/lib/util";
import { audit } from "@/lib/audit";
import { inScopeMatch } from "@/lib/scope";

const RULINGS = ["PENDING", "REJECTED_FORM", "REJECTED_MERIT", "ACCEPTED"];
const lines = (v: string | null) => (v ?? "").split("\n").map((x) => x.trim()).filter(Boolean);

/** تسجيل احتجاج نادٍ على مباراة (أو تعديله) — يظهر في قرار الجولة عند حسمه */
export async function saveProtest(f: FormData) {
  const u = await requireUser("comp.reports");
  const matchId = int(f, "matchId")!;
  await attempt(`/matches/${matchId}?tab=report`, async () => {
    if (!(await inScopeMatch(u, matchId))) throw new UserError("خارج نطاق صلاحياتك");
    const [m] = await db.select().from(matches).where(eq(matches.id, matchId));
    if (!m) throw new UserError("المباراة غير موجودة");
    const clubId = int(f, "clubId")!;
    if (clubId !== m.homeClubId && clubId !== m.awayClubId) throw new UserError("النادي المحتج ليس من فريقي المباراة");
    const ruling = str(f, "ruling") ?? "PENDING";
    if (!RULINGS.includes(ruling)) throw new UserError("حكم غير صالح");
    const v = { clubId, ruling, filedOn: str(f, "filedOn"), subject: str(f, "subject"), rulingText: str(f, "rulingText"), refs: lines(str(f, "refs")) };
    const id = int(f, "id");
    if (id) {
      await db.update(matchProtests).set(v).where(eq(matchProtests.id, id));
      await audit(u, "تعديل احتجاج على مباراة", "Match", matchId, { protestId: id, ruling });
      return "حُفظ الاحتجاج — حدّث قرار الجولة إن كان مسودة (🔄 تحديث من بيانات المنظومة)";
    }
    await db.insert(matchProtests).values({ matchId, ...v, createdBy: u.id });
    await audit(u, "تسجيل احتجاج على مباراة", "Match", matchId, { clubId, ruling });
    return "سُجّل الاحتجاج";
  });
}

export async function deleteProtest(f: FormData) {
  const u = await requireUser("comp.reports");
  const matchId = int(f, "matchId")!;
  await attempt(`/matches/${matchId}?tab=report`, async () => {
    if (!(await inScopeMatch(u, matchId))) throw new UserError("خارج نطاق صلاحياتك");
    await db.delete(matchProtests).where(eq(matchProtests.id, int(f, "id")!));
    await audit(u, "حذف احتجاج على مباراة", "Match", matchId);
    return "حُذف الاحتجاج";
  });
}
