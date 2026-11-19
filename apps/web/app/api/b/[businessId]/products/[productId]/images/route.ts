import { NextResponse, type NextRequest } from "next/server";
import { classifyUpload } from "@sa/storage";
import { WHATSAPP_IMAGE_MAX_BYTES } from "@sa/whatsapp";
import { blobStore, putEncrypted } from "@/lib/files";
import { NotAllowedError, requireEditor, tenant } from "@/lib/session";

export const dynamic = "force-dynamic";

const MAX_PER_PRODUCT = 8;
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Upload one product photo (multipart field "file"). Owner/admin only. JPEG or
 * PNG up to 5 MB, which is what WhatsApp accepts for image messages. Stored
 * encrypted.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ businessId: string; productId: string }> }) {
  const { businessId, productId } = await ctx.params;
  if (!UUID.test(productId)) return NextResponse.json({ error: "Unknown product." }, { status: 404 });
  let user;
  try {
    ({ user } = await requireEditor(businessId));
  } catch (e) {
    if (e instanceof NotAllowedError) return NextResponse.json({ error: e.message }, { status: 403 });
    throw e;
  }

  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > WHATSAPP_IMAGE_MAX_BYTES + 64 * 1024) return NextResponse.json({ error: "Photos must be under 5 MB." }, { status: 413 });

  let file: File | null = null;
  try {
    const f = (await req.formData()).get("file");
    file = f instanceof File ? f : null;
  } catch {
    /* fallthrough */
  }
  if (!file) return NextResponse.json({ error: "No file received." }, { status: 400 });

  const bytes = Buffer.from(await file.arrayBuffer());
  const name = file.name.replace(/[\\/\u0000-\u001f]/g, "_").slice(-200) || "photo";
  const kind = classifyUpload(name, bytes, { maxBytes: WHATSAPP_IMAGE_MAX_BYTES });
  if (!kind.ok) return NextResponse.json({ error: kind.error }, { status: 415 });
  if (kind.mime !== "image/jpeg" && kind.mime !== "image/png") {
    return NextResponse.json({ error: "Use a JPG or PNG photo (WhatsApp doesn't send other formats)." }, { status: 415 });
  }
  const mime = kind.mime;

  let storageKey: string | undefined;
  try {
    const result = await tenant(businessId, async (trx) => {
      const product = await trx.selectFrom("products").select("id").where("id", "=", productId).executeTakeFirst();
      if (!product) return { error: "That product no longer exists. Save the list and try again.", status: 404 } as const;
      const { n } = await trx
        .selectFrom("product_images")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("product_id", "=", productId)
        .executeTakeFirstOrThrow();
      if (Number(n) >= MAX_PER_PRODUCT) return { error: `Up to ${MAX_PER_PRODUCT} photos per product.`, status: 409 } as const;
      storageKey = await putEncrypted(trx, businessId, bytes);
      const image = await trx
        .insertInto("product_images")
        .values({ business_id: businessId, product_id: productId, storage_path: storageKey, mime_type: mime, size_bytes: bytes.length, position: Number(n), uploaded_by: user.id })
        .returning(["id"])
        .executeTakeFirstOrThrow();
      return { image } as const;
    });
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(result, { status: 201 });
  } catch (e) {
    if (storageKey) await blobStore().delete(storageKey).catch(() => {});
    console.error("[product-photo] upload failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Upload failed. Please try again." }, { status: 500 });
  }
}
