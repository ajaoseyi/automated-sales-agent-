import { NextResponse, type NextRequest } from "next/server";
import { classifyUpload } from "@sa/storage";
import { blobStore, putEncrypted } from "@/lib/files";
import { enqueueExtractDocument } from "@/lib/jobs";
import { NotAllowedError, requireEditor, tenant } from "@/lib/session";

export const dynamic = "force-dynamic";

const maxBytes = () => Math.max(1, Number(process.env.MAX_UPLOAD_MB || 20)) * 1024 * 1024;

/** Upload one document (multipart field "file"). Owner/admin only. Stored encrypted. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await ctx.params;
  let user;
  try {
    ({ user } = await requireEditor(businessId));
  } catch (e) {
    if (e instanceof NotAllowedError) return NextResponse.json({ error: e.message }, { status: 403 });
    throw e; // notFound()/redirect() from the session helpers
  }

  // Reject oversized bodies before buffering them.
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > maxBytes() + 64 * 1024) return NextResponse.json({ error: `Files must be under ${process.env.MAX_UPLOAD_MB || 20} MB.` }, { status: 413 });

  let file: File | null = null;
  try {
    const f = (await req.formData()).get("file");
    file = f instanceof File ? f : null;
  } catch {
    /* fallthrough */
  }
  if (!file) return NextResponse.json({ error: "No file received." }, { status: 400 });

  const bytes = Buffer.from(await file.arrayBuffer());
  const name = file.name.replace(/[\\/\u0000-\u001f]/g, "_").slice(-200) || "upload";
  const kind = classifyUpload(name, bytes, { maxBytes: maxBytes() });
  if (!kind.ok) return NextResponse.json({ error: kind.error }, { status: 415 });

  let storageKey: string | undefined;
  try {
    const doc = await tenant(businessId, async (trx) => {
      storageKey = await putEncrypted(trx, businessId, bytes);
      return trx
        .insertInto("documents")
        .values({
          business_id: businessId,
          storage_path: storageKey,
          original_name: name,
          type: kind.type,
          mime_type: kind.mime,
          size_bytes: bytes.length,
          uploaded_by: user.id,
          scan_status: "skipped", // TODO(security): virus scan before extraction
        })
        .returning(["id", "original_name", "type", "size_bytes", "created_at"])
        .executeTakeFirstOrThrow();
    });
    // Picked up by the extraction worker (M3). Failure to enqueue isn't fatal: the
    // document is saved and can be re-queued.
    await enqueueExtractDocument({ businessId, documentId: doc.id }).catch((e) => console.error("[upload] enqueue failed:", e.message));
    return NextResponse.json({ document: doc }, { status: 201 });
  } catch (e) {
    if (storageKey) await blobStore().delete(storageKey).catch(() => {});
    console.error("[upload] failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Upload failed. Please try again." }, { status: 500 });
  }
}
