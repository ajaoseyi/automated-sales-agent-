import "server-only";
import { listInbox, type InboxFilter, type Tx } from "@sa/db";

/** The list plus the "Needs a person" count, in one tenant transaction. */
export async function loadInboxList(trx: Tx, businessId: string, userId: string, filter: InboxFilter, search: string) {
  const rows = await listInbox(trx, businessId, userId, { filter, search });
  const needs = await trx
    .selectFrom("conversations")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("business_id", "=", businessId)
    .where("status", "=", "paused_for_human")
    .executeTakeFirstOrThrow();
  return { rows, needsPerson: Number(needs.n) };
}
