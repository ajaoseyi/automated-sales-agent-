import type { Job } from "pg-boss";
import { withSystem, type BusinessJob, type Db, type Tx } from "@sa/db";

export interface JobContext<T> {
  job: Job<T>;
  /** Run DB work scoped to the job's business (RLS, actor = system). */
  tx<R>(fn: (trx: Tx) => Promise<R>): Promise<R>;
}

/**
 * Wrap a job handler so every DB call it makes is scoped to job.data.businessId.
 * A handler can never read or write another business's rows, and RLS blocks
 * writes to sensitive tables regardless of what the handler tries.
 */
export function businessHandler<T extends BusinessJob>(db: Db, fn: (ctx: JobContext<T>) => Promise<void>) {
  return async (jobs: Job<T>[]) => {
    for (const job of jobs) {
      const businessId = job.data?.businessId;
      if (!businessId) throw new Error(`job ${job.id} on ${job.name} has no businessId`);
      await fn({ job, tx: (f) => withSystem(db, { businessId }, f) });
    }
  };
}
