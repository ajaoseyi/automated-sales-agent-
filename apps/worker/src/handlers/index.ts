import { QUEUES, type Db } from "@sa/db";
import { agentTurnHandler } from "./agent-turn";

/**
 * Queue name -> handler. Handlers are added per milestone:
 *   M3 extract-document, merge-profile · M4 interview-step, embed-cards · M5 agent-turn
 */
export type HandlerMap = Record<string, (jobs: any[]) => Promise<void>>;

export function buildHandlers(db: Db): HandlerMap {
  return {
    [QUEUES.agentTurn.name]: agentTurnHandler(db),
  };
}
