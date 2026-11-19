import { NextResponse, type NextRequest } from "next/server";
import { getDecrypted } from "@/lib/files";
import { requireMember, tenant } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Serve a product photo to members of the business (decrypted on the fly). */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ businessId: string; imageId: string }> }) {
  const { businessId, imageId } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(imageId)) return new NextResponse("Not found", { status: 404 });
  await requireMember(businessId);
  const out = await tenant(businessId, async (trx) => {
    const img = await trx.selectFrom("product_images").select(["storage_path", "mime_type"]).where("id", "=", imageId).executeTakeFirst();
    return img ? { mime: img.mime_type, bytes: await getDecrypted(trx, businessId, img.storage_path) } : null;
  });
  if (!out) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(out.bytes), {
    headers: { "content-type": out.mime, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" },
  });
}
