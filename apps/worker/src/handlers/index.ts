import type { Db } from "@sa/db";

/**
 * Queue name -> handler. Handlers are added per milestone:
 *   M3 extract-document, merge-profile · M4 interview-step, embed-cards · M5 agent-turn
 */
export type HandlerMap = Record<string, (jobs: any[]) => Promise<void>>;

export function buildHandlers(_db: Db): HandlerMap {
  return {};
}
