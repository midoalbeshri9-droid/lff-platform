import { NextResponse } from "next/server";
import { destroySession } from "@/lib/auth";

export async function POST(req: Request) {
  // يُقبل الخروج من صفحات المنظومة فقط (لا يستطيع موقع آخر تسجيل خروج المستخدم)
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(req.url).host && origin !== "null") return new NextResponse("forbidden", { status: 403 });
  await destroySession();
  return NextResponse.redirect(new URL("/login", req.url), 303);
}
