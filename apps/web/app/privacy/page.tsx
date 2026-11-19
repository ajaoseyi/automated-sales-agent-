import type { Metadata } from "next";
import { LegalPage, privacyContact } from "@/components/LegalPage";

export const metadata: Metadata = { title: "Privacy Policy · Sales Agent" };
export const dynamic = "force-dynamic";

export default function PrivacyPage() {
  const contact = privacyContact();
  return (
    <LegalPage title="Privacy Policy">
      <p>
        Sales Agent is an AI sales assistant that businesses connect to their WhatsApp Business number. It answers
        customer questions about the business&apos;s products, prices and delivery, and hands conversations to the
        business&apos;s staff when needed. This policy explains what data the service handles and how.
      </p>

      <h2>Who is responsible</h2>
      <p>
        Each business that uses Sales Agent decides how it talks to its customers and is responsible for its own
        customer relationships. We process customer messages on the business&apos;s behalf, only to provide the service.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li><strong>Customers who message a business on WhatsApp:</strong> your WhatsApp phone number, your WhatsApp profile name, the messages you send and receive in that chat, and the time they were sent.</li>
        <li><strong>Business users:</strong> name, email address, and the business information you enter or upload (products, prices, delivery areas, policies and documents).</li>
        <li><strong>Technical data:</strong> basic server logs (IP address, time, request path) kept for security and troubleshooting.</li>
      </ul>

      <h2>How we use it</h2>
      <ul>
        <li>To read customer messages and send replies on behalf of the business.</li>
        <li>To show conversations to the business&apos;s staff so they can take over a chat.</li>
        <li>To keep the service secure, prevent abuse and fix problems.</li>
      </ul>
      <p>We do not sell personal data and we do not use it for advertising.</p>

      <h2>AI processing</h2>
      <p>
        To write replies, the content of a conversation and the business&apos;s own information are sent to an AI model
        provider. They are used only to generate the reply.
      </p>

      <h2>Who we share it with</h2>
      <ul>
        <li><strong>Meta (WhatsApp Business Platform)</strong>, which delivers the messages.</li>
        <li><strong>AI model providers</strong>, to generate replies as described above.</li>
        <li><strong>Hosting providers</strong> that store the data on our behalf.</li>
        <li>Authorities, where the law requires it.</li>
      </ul>

      <h2>How long we keep it</h2>
      <p>
        We keep conversations for as long as the business uses the service, or until deletion is requested. Server logs
        are kept for a short period for security.
      </p>

      <h2>Security</h2>
      <p>
        Data is sent over encrypted connections. Each business&apos;s data is kept separate from every other business&apos;s
        data, and uploaded files are encrypted at rest.
      </p>

      <h2>Your choices and rights</h2>
      <p>
        You can ask to see, correct or delete your data. See <a href="/data-deletion">how to delete your data</a>.
        Customers can also stop the chat at any time by not messaging the business, or by blocking the number in WhatsApp.
      </p>

      <h2>Contact</h2>
      <p>
        {contact ? (
          <>
            Questions about this policy: <a href={`mailto:${contact}`}>{contact}</a>.
          </>
        ) : (
          <>Questions about this policy: contact the business you chatted with on WhatsApp.</>
        )}
      </p>
    </LegalPage>
  );
}
