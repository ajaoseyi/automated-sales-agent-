import type { PgBoss, WorkOptions } from "pg-boss";
import { QUEUES, type Db } from "@sa/db";
import { agentTurnHandler } from "./agent-turn";
import { extractDocumentHandler } from "./extract-document";
import { mergeProfileHandler } from "./merge-profile";
import { interviewStepHandler } from "./interview-step";
import { embedCardsHandler } from "./embed-cards";
import { notifyHandoffHandler } from "./notify-handoff";
import { summarizeConversationHandler } from "./summarize-conversation";
import { handbackSweepHandler } from "./handback-sweep";
import { notifyPushHandler } from "./notify-push";

/**
 * Queue name -> handler (optionally with pg-boss work options). Handlers are added per milestone:
 *   M3 extract-document, merge-profile · M4 interview-step, embed-cards · M5 agent-turn
 */
type Handler = (jobs: any[]) => Promise<void>;
export type HandlerMap = Record<string, Handler | { handler: Handler; options: WorkOptions }>;

export function buildHandlers(db: Db, boss: PgBoss): HandlerMap {
  return {
    [QUEUES.agentTurn.name]: agentTurnHandler(db, boss),
    [QUEUES.notifyHandoff.name]: notifyHandoffHandler(db),
    [QUEUES.notifyPush.name]: notifyPushHandler(db),
    [QUEUES.handbackSweep.name]: handbackSweepHandler(db, boss),
    [QUEUES.summarizeConversation.name]: summarizeConversationHandler(db, boss),
    // includeMetadata gives retryCount/retryLimit, so only the last attempt marks a document failed.
    [QUEUES.extractDocument.name]: { handler: extractDocumentHandler(db, boss), options: { includeMetadata: true, batchSize: 1 } },
    [QUEUES.mergeProfile.name]: mergeProfileHandler(db, boss),
    [QUEUES.interviewStep.name]: { handler: interviewStepHandler(db, boss), options: { includeMetadata: true, batchSize: 1 } },
    [QUEUES.embedCards.name]: embedCardsHandler(db),
  };
}
