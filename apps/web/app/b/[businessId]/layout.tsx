import { TopBar } from "@/components/TopBar";
import { requireUser } from "@/lib/session";

export default async function BusinessLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  return (
    <>
      <TopBar email={user.email} />
      {children}
    </>
  );
}
