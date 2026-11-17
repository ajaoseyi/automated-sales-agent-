import { redirect } from "next/navigation";
import { firstOpenStep, getProgress } from "@/lib/onboarding";
import { tenant } from "@/lib/session";

export const dynamic = "force-dynamic";

/** /b/:id/onboarding → the first step that isn't done yet (or Review). */
export default async function OnboardingIndex({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const p = await tenant(businessId, (trx) => getProgress(trx, businessId));
  redirect(`/b/${businessId}/onboarding/${firstOpenStep(p)}`);
}
