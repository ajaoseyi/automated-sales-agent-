import type { Metadata } from "next";
import { LegalPage, privacyContact } from "@/components/LegalPage";

export const metadata: Metadata = { title: "Data Deletion · Sales Agent" };
export const dynamic = "force-dynamic";

export default function DataDeletionPage() {
  const contact = privacyContact();
  return (
    <LegalPage title="Data Deletion Instructions">
      <p>
        You can ask us to delete the data Sales Agent holds about you: your WhatsApp number, your profile name and your
        chat messages with businesses that use the service.
      </p>

      <h2>How to request deletion</h2>
      <ol>
        <li>
          {contact ? (
            <>
              Email <a href={`mailto:${contact}?subject=Data%20deletion%20request`}>{contact}</a> with the subject
              &quot;Data deletion request&quot;.
            </>
          ) : (
            <>Send a message to the business you chatted with, saying you want your data deleted.</>
          )}
        </li>
        <li>Include the WhatsApp number you used and the name of the business you chatted with.</li>
        <li>We may ask you to confirm the request from that WhatsApp number, to make sure it&apos;s really you.</li>
      </ol>

      <h2>What happens next</h2>
      <p>
        Within 30 days we delete your customer record, your conversations and their messages from that business&apos;s
        account, and we confirm when it&apos;s done. Copies in encrypted backups are removed as those backups expire.
      </p>
      <p>
        Messages also stay on your own phone and on the business&apos;s WhatsApp, which we don&apos;t control. You can delete
        them in WhatsApp.
      </p>

      <p className="muted">
        See also our <a href="/privacy">Privacy Policy</a>.
      </p>
    </LegalPage>
  );
}
