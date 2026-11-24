import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseStatuses, parseWebhook, verifySignature } from "../src/index";

const body = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "942853398765091",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "15551722601", phone_number_id: "1411288145408304" },
            contacts: [{ profile: { name: "Tunde" }, wa_id: "2348012345678" }],
            messages: [
              { from: "2348012345678", id: "wamid.A", timestamp: "1763460000", type: "text", text: { body: "How much is the Camry?" } },
              { from: "2348012345678", id: "wamid.B", timestamp: "1763460001", type: "image", image: { id: "media-1", caption: "this one" } },
            ],
          },
        },
      ],
    },
  ],
};

describe("parseWebhook", () => {
  it("extracts text and media messages with the business number id", () => {
    const out = parseWebhook(body);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      phoneNumberId: "1411288145408304",
      from: "2348012345678",
      customerName: "Tunde",
      messageId: "wamid.A",
      type: "text",
      text: "How much is the Camry?",
      mediaId: null,
    });
    expect(out[1]).toMatchObject({ type: "image", text: "[image] this one", mediaId: "media-1" });
  });

  it("ignores status updates and other objects", () => {
    const statuses = { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "1" }, statuses: [{ id: "wamid.X", status: "read" }] } }] }] };
    expect(parseWebhook(statuses)).toEqual([]);
    expect(parseWebhook({ object: "page" })).toEqual([]);
    expect(parseWebhook(null)).toEqual([]);
  });
});

describe("verifySignature", () => {
  const raw = JSON.stringify(body);
  const sig = "sha256=" + createHmac("sha256", "s3cret").update(raw).digest("hex");

  it("accepts the right signature", () => {
    expect(verifySignature(raw, sig, "s3cret")).toBe(true);
  });
  it("rejects a wrong secret, tampered body, or missing header", () => {
    expect(verifySignature(raw, sig, "other")).toBe(false);
    expect(verifySignature(raw + " ", sig, "s3cret")).toBe(false);
    expect(verifySignature(raw, null, "s3cret")).toBe(false);
    expect(verifySignature(raw, "sha256=abc", "s3cret")).toBe(false);
  });
});

describe("parseStatuses", () => {
  const statusBody = (statuses: unknown[]) => ({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "1411288145408304" }, statuses } }] }],
  });

  it("reads sent / delivered / read ticks", () => {
    const out = parseStatuses(statusBody([
      { id: "wamid.X", status: "delivered", timestamp: "1763460000", recipient_id: "2348012345678" },
      { id: "wamid.Y", status: "read", timestamp: "1763460001" },
      { id: "wamid.Z", status: "deleted" },
    ]));
    expect(out).toEqual([
      { phoneNumberId: "1411288145408304", messageId: "wamid.X", status: "delivered", error: null },
      { phoneNumberId: "1411288145408304", messageId: "wamid.Y", status: "read", error: null },
    ]);
  });

  it("explains failures in plain words when the code is known", () => {
    const [known, unknown] = parseStatuses(statusBody([
      { id: "wamid.F", status: "failed", errors: [{ code: 131047, title: "Re-engagement message" }] },
      { id: "wamid.G", status: "failed", errors: [{ code: 1, title: "Odd", error_data: { details: "Something odd" } }] },
    ]));
    expect(known!.error).toMatch(/24 hours/);
    expect(unknown!.error).toBe("Something odd");
  });

  it("ignores customer messages", () => {
    expect(parseStatuses(body)).toEqual([]);
  });
});
