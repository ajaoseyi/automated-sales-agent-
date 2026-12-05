import "server-only";
import { PgBoss } from "pg-boss";
import { PGBOSS_SCHEMA, QUEUES, type BusinessJob } from "@sa/db";

// The web app only enqueues; it never works jobs. One client, started lazily
// and cached across dev hot reloads.
const g = globalThis as unknown as { __saBoss?: Promise<PgBoss> };

function boss(): Promise<PgBoss> {
  g.__saBoss ??= (async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const b = new PgBoss({ connectionString: url, schema: PGBOSS_SCHEMA, migrate: false, createSchema: false, supervise: false, schedule: false, max: 2 });
    b.on("error", (e) => console.error("[web] pg-boss error:", e.message));
    await b.start();
    return b;
  })().catch((e) => {
    g.__saBoss = undefined;
    throw e;
  });
  return g.__saBoss;
}

export async function enqueueExtractDocument(job: BusinessJob & { documentId: string }) {
  return (await boss()).send(QUEUES.extractDocument.name, job, { singletonKey: job.documentId });
}

/**
 * Queue an agent reply. The short delay lets a customer's burst of messages
 * ("hi" / "how much" / "for the red one") land before the agent answers; the
 * worker only replies to the latest inbound message in the conversation.
 */
export async function enqueueAgentTurn(job: BusinessJob & { conversationId: string; messageId: string; handback?: boolean }) {
  return (await boss()).send(QUEUES.agentTurn.name, job, { singletonKey: job.messageId, startAfter: job.handback ? 0 : 3 });
}

/**
 * Push a customer's message in a chat a person is handling to teammates'
 * devices. One job per chat at a time, a few seconds later, so a burst of
 * messages becomes one notification.
 */
export async function enqueueNotifyPush(job: BusinessJob & { conversationId: string }) {
  return (await boss()).send(QUEUES.notifyPush.name, job, { singletonKey: job.conversationId, startAfter: 5 });
}

/**
 * Rebuild the draft profile (document cards, FAQs, tone, coverage). Collapsed
 * per business, with a short delay so several quick saves trigger one merge.
 */
export async function enqueueMergeProfile(job: BusinessJob) {
  return (await boss()).send(QUEUES.mergeProfile.name, job, { singletonKey: job.businessId, startAfter: 2 });
}

/** Let the worker read the owner's latest interview answer (follow-up or save + next question). */
export async function enqueueInterviewStep(job: BusinessJob & { sessionId: string; messageId: string }) {
  return (await boss()).send(QUEUES.interviewStep.name, job, { singletonKey: job.messageId });
}
