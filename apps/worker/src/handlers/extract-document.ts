import type { PgBoss } from "pg-boss";
import { QUEUES, sql, type BusinessJob, type Db, type DocumentExtraction, type Tx } from "@sa/db";
import { chat, llmAvailable, traced, withTraceAttributes } from "@sa/llm";
import { businessHandler } from "../handler";
import { readStoredPhoto } from "../agent/media";
import { extractText } from "../extract/text";
import { anonymiseChat, parseWhatsApp, redactText } from "../extract/redact";
import { extractFromText, type LlmCall } from "../extract/extract";

export interface ExtractDocumentJob extends BusinessJob {
  documentId: string;
}

/** Enqueue a profile merge shortly after, collapsing bursts (several uploads) into one. */
export async function queueMerge(boss: PgBoss, businessId: string) {
  await boss.send(QUEUES.mergeProfile.name, { businessId }, { singletonKey: businessId, startAfter: 3 });
}

/**
 * Read one uploaded document: decrypt → text → redact → model extraction →
 * verified result stored on the document → queue a profile merge.
 *
 * Model failures are retried by pg-boss (backoff); only the last attempt marks
 * the document "failed". Unreadable files are "unsupported" straight away.
 * The model call runs outside any transaction.
 */
export function extractDocumentHandler(db: Db, boss: PgBoss) {
  return businessHandler<ExtractDocumentJob>(db, ({ job, tx }) => {
    const { businessId, documentId } = job.data;
    const meta = job as unknown as { retryCount?: number; retryLimit?: number };
    const lastAttempt = (meta.retryCount ?? 0) >= (meta.retryLimit ?? 0);
    return withTraceAttributes({ traceName: "extract-document", tags: ["extraction"], metadata: { businessId, documentId, jobId: job.id } }, () =>
      traced("extract-document", { type: "chain" }, async (obs) => {
        const doc = await tx((trx) => start(trx, documentId));
        if (!doc) {
          obs.update({ output: { skipped: "document deleted or already done" } });
          return;
        }
        const finish = (status: "done" | "failed" | "unsupported", patch: { extraction?: DocumentExtraction; error?: string; chars?: number }) =>
          tx((trx) =>
            trx
              .updateTable("documents")
              .set({
                extraction_status: status,
                extraction: patch.extraction ? JSON.stringify(patch.extraction) : null,
                extraction_error: patch.error ?? null,
                text_chars: patch.chars ?? null,
                extracted_at: sql`now()`,
              })
              .where("id", "=", documentId)
              .execute(),
          );

        // 1. text
        const bytes = await tx((trx) => readStoredPhoto(trx, businessId, doc.storage_path));
        let textResult;
        try {
          textResult = await extractText(doc.type, bytes);
        } catch (e) {
          textResult = { ok: false as const, reason: "The file couldn't be opened. It may be damaged or password-protected." };
          console.warn(`[extract] ${documentId}: text extraction failed: ${e instanceof Error ? e.message : e}`);
        }
        if (!textResult.ok) {
          await finish("unsupported", { error: textResult.reason });
          await queueMerge(boss, businessId);
          obs.update({ output: { unsupported: textResult.reason } });
          return;
        }

        // 2. privacy: rename chat participants, then strip phones/emails/account numbers
        const kind = doc.type === "whatsapp" ? "chat" : "document";
        let text = textResult.text;
        let redactions = 0;
        let businessKnown: boolean | undefined;
        if (kind === "chat") {
          const anon = anonymiseChat(parseWhatsApp(text), [doc.business_name, doc.agent_name].filter(Boolean) as string[]);
          text = anon.transcript;
          redactions += anon.count;
          businessKnown = anon.businessKnown;
        }
        const red = redactText(text);
        text = red.text;
        redactions += red.count;
        if (!text.trim()) {
          await finish("unsupported", { error: "No readable text was found in this file.", chars: 0 });
          await queueMerge(boss, businessId);
          return;
        }

        if (!llmAvailable("REASONING")) {
          // Not retryable until the operator changes config; leave it pending for a later retry.
          await tx((trx) =>
            trx.updateTable("documents").set({ extraction_status: "pending", extraction_error: "Waiting: AI reading is switched off on this server." }).where("id", "=", documentId).execute(),
          );
          obs.update({ level: "WARNING", output: { skipped: "no LLM available" } });
          return;
        }

        // 3. model extraction (outside any transaction), one usage event per call
        const llm: LlmCall = async (messages) => {
          const t0 = Date.now();
          let error: string | null = null;
          try {
            return await chat(messages, { profile: "REASONING", temperature: 0, maxTokens: 3000, timeoutMs: 120_000, traceName: "extract-chunk" });
          } catch (e) {
            error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
            throw e;
          } finally {
            await tx((trx) =>
              trx.insertInto("usage_events").values({ business_id: businessId, kind: "model_call", profile: "reasoning", latency_ms: Date.now() - t0, error }).execute(),
            ).catch(() => {});
          }
        };
        try {
          const extraction = await extractFromText({ kind, text, businessName: doc.business_name, situations: doc.situations, businessKnown, redactions, llm });
          await finish("done", { extraction, chars: text.length });
          obs.update({
            output: { rules: extraction.situations.length, other: extraction.other_rules.length, faqs: extraction.faqs.length, ...extraction.stats },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (lastAttempt) {
            await finish("failed", { error: "The AI couldn't read this document. Try Retry later.", chars: text.length });
            await queueMerge(boss, businessId);
            obs.update({ level: "ERROR", statusMessage: msg });
            return;
          }
          await tx((trx) => trx.updateTable("documents").set({ extraction_status: "pending", extraction_error: "Retrying shortly…" }).where("id", "=", documentId).execute());
          throw e; // pg-boss retries with backoff
        }
        await queueMerge(boss, businessId);
      }),
    );
  });
}

/** Load the document + what the prompt needs, and mark it processing. Null if gone or already done. */
async function start(trx: Tx, documentId: string) {
  const doc = await trx
    .selectFrom("documents")
    .innerJoin("businesses", "businesses.id", "documents.business_id")
    .select(["documents.storage_path", "documents.type", "documents.extraction_status", "businesses.name as business_name", "businesses.identity"])
    .where("documents.id", "=", documentId)
    .executeTakeFirst();
  if (!doc || doc.extraction_status === "done" || doc.extraction_status === "unsupported") return null;
  await trx.updateTable("documents").set({ extraction_status: "processing", extraction_error: null }).where("id", "=", documentId).execute();
  const situations = await trx.selectFrom("situations").select(["key", "situation", "capture"]).orderBy("sort_order").execute();
  const identity = (doc.identity ?? {}) as Record<string, unknown>;
  return { ...doc, agent_name: typeof identity.agent_name === "string" ? identity.agent_name : null, situations };
}
