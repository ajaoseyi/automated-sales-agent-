import type { Queue } from "pg-boss";

export const PGBOSS_SCHEMA = "pgboss";

/**
 * Every pg-boss queue the system uses. Queues are created by the migration
 * (owner role) so the app role never needs DDL rights. Retries use exponential
 * backoff so rate-limited model calls retry without blocking requests.
 */
export const QUEUES = {
  /** One customer turn through the agent graph. */
  agentTurn: { name: "agent-turn", options: { retryLimit: 4, retryDelay: 5, retryBackoff: true, retryDelayMax: 120, expireInSeconds: 300 } },
  /** Text-extract + LLM-extract one uploaded document. */
  extractDocument: { name: "extract-document", options: { retryLimit: 5, retryDelay: 15, retryBackoff: true, retryDelayMax: 600, expireInSeconds: 900 } },
  /** Merge per-document extractions into a draft profile + coverage map. */
  mergeProfile: { name: "merge-profile", options: { retryLimit: 5, retryDelay: 15, retryBackoff: true, retryDelayMax: 600, expireInSeconds: 900 } },
  /** Produce the next interview question / follow-up. */
  interviewStep: { name: "interview-step", options: { retryLimit: 4, retryDelay: 5, retryBackoff: true, retryDelayMax: 120, expireInSeconds: 300 } },
  /** Embed approved protocol cards. */
  embedCards: { name: "embed-cards", options: { retryLimit: 5, retryDelay: 30, retryBackoff: true, retryDelayMax: 900, expireInSeconds: 600 } },
  /** Alert the sales person that a chat was handed over (silently) to them. */
  notifyHandoff: { name: "notify-handoff", options: { retryLimit: 5, retryDelay: 10, retryBackoff: true, retryDelayMax: 300, expireInSeconds: 120 } },
  /** Every 10 minutes: remind about paused chats nobody answered for 12 h; hand them back to the AI 2 h later. */
  handbackSweep: { name: "handback-sweep", options: { policy: "singleton", retryLimit: 1, retryDelay: 60, expireInSeconds: 540 } },
  /** Web Push to teammates' devices: a customer wrote in a chat a person is handling. */
  notifyPush: { name: "notify-push", options: { retryLimit: 2, retryDelay: 10, retryBackoff: true, retryDelayMax: 120, expireInSeconds: 120 } },
  /**
   * Fold messages that left the agent's history window into the conversation's rolling summary.
   * "short": at most one waiting job per conversation (singletonKey), while a running one can queue its follow-up.
   */
  summarizeConversation: { name: "summarize-conversation", options: { policy: "short", retryLimit: 3, retryDelay: 30, retryBackoff: true, retryDelayMax: 600, expireInSeconds: 300 } },
} as const satisfies Record<string, { name: string; options: Omit<Queue, "name"> }>;

/** Every 10 minutes. */
export const HANDBACK_SWEEP_CRON = "*/10 * * * *";

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES]["name"];

/** Every job payload carries the business it belongs to; workers run withSystem({businessId}). */
export interface BusinessJob {
  businessId: string;
}
