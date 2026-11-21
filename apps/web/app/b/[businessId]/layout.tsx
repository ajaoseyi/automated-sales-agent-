import { TopBar } from "@/components/TopBar";
import { requireMember, requireUser, tenant } from "@/lib/session";

export default async function BusinessLayout({ children, params }: { children: React.ReactNode; params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const user = await requireUser();
  await requireMember(businessId);
  const business = await tenant(businessId, (trx) => trx.selectFrom("businesses").select(["id", "name"]).where("id", "=", businessId).executeTakeFirstOrThrow());
  return (
    <>
      <TopBar email={user.email} business={business} />
      {children}
    </>
  );
}
