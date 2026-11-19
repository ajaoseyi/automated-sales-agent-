import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { DocumentExtraction } from "@sa/db";
import { anonymiseChat, parseWhatsApp, redactText } from "../src/extract/redact";
import { chunkText, extractFromText, firstJsonObject, quoteFound, type LlmCall } from "../src/extract/extract";
import { mergeProfile } from "../src/extract/merge";
import { extractText } from "../src/extract/text";

const SITUATIONS = [
  { key: "refund_request", situation: "Customer wants money back", capture: "refund rule" },
  { key: "late_delivery", situation: "Order is late", capture: "what to say" },
  { key: "payment_methods", situation: "How to pay", capture: "methods" },
];

describe("redaction", () => {
  it("removes phone numbers, emails and account numbers", () => {
    const r = redactText("Call 0803 123 4567 or +234 810 000 0000, mail ada@shop.ng, pay into 0123456789. Price ₦28,500.");
    expect(r.text).toBe("Call [PHONE] or [PHONE], mail [EMAIL], pay into [ACCOUNT_NUMBER]. Price ₦28,500.");
    expect(r.count).toBe(4);
  });

  it("renames WhatsApp participants and their names inside messages; no phone digits survive", async () => {
    const raw = await readFile(new URL("../../../packages/db/src/seed/fixtures/whatsapp-chat-1.txt", import.meta.url), "utf8");
    const msgs = parseWhatsApp(raw);
    expect(msgs.length).toBeGreaterThan(5);
    expect(msgs.some((m) => /end-to-end encrypted/.test(m.body))).toBe(false);
    const anon = anonymiseChat(msgs, ["Kemi's Closet (Demo)", "Tolu"]);
    expect(anon.businessKnown).toBe(true);
    expect(anon.transcript).toMatch(/^Customer 1: Good morning ma/m);
    expect(anon.transcript).toMatch(/^Business: Good morning dear/m);
    const final = redactText(anon.transcript).text;
    expect(final).not.toMatch(/\+234|800 000/);
  });

  it("falls back to Person A/B when no sender matches the business", () => {
    const anon = anonymiseChat([{ sender: "Chioma Obi", body: "hi" }, { sender: "Shop", body: "Hello Chioma, how can I help?" }], ["Totally Different Ltd"]);
    expect(anon.businessKnown).toBe(false);
    expect(anon.transcript).toBe("Person A: hi\nPerson B: Hello Person A, how can I help?");
  });
});

describe("helpers", () => {
  it("finds quotes despite case, spacing, curly quotes and ellipses", () => {
    const src = "Refunds: we accept returns within 3 days of delivery. Customer pays the return delivery fee.".toLowerCase().replace(/[^\p{L}\p{N}'"₦%[\]-]+/gu, " ").replace(/\s+/g, " ");
    expect(quoteFound("We accept returns  within 3 days of delivery", src)).toBe(true);
    expect(quoteFound("returns within 3 days … pays the return delivery fee", src)).toBe(true);
    expect(quoteFound("returns within 7 days", src)).toBe(false);
    expect(quoteFound("...", src)).toBe(false);
  });

  it("chunks on line boundaries without losing text", () => {
    const text = Array.from({ length: 50 }, (_, i) => `Line ${i} `.repeat(20)).join("\n");
    const chunks = chunkText(text, 1000);
    expect(chunks.length).toBeGreaterThan(5);
    expect(chunks.every((c) => c.length <= 1000)).toBe(true);
    expect(chunks.join("")).toBe(text);
  });

  it("pulls the first JSON object out of chatty or fenced replies", () => {
    expect(firstJsonObject('Sure!\n```json\n{"a":{"b":"x}"}}\n```\nthanks {"c":1}')).toEqual({ a: { b: "x}" } });
    expect(() => firstJsonObject("no json here")).toThrow();
  });
});

describe("extractFromText (fake model)", () => {
  const doc = "RETURNS POLICY\nWe accept returns within 3 days of delivery if the item is unused.\nRefunds go back to your bank account within 48 hours.\nLate orders: we apologise and give a new delivery date.";

  it("keeps quoted rules, drops invented ones, maps unknown keys to other rules, and retries non-JSON once", async () => {
    const replies = [
      "I think the answer is...",
      JSON.stringify({
        situations: [
          { key: "refund_request", rule: "Accept returns within 3 days of delivery if unused.", evidence: "We accept returns within 3 days of delivery if the item is unused.", internal: false },
          { key: "payment_methods", rule: "Accept payment on delivery.", evidence: "We accept payment on delivery", internal: false },
          { key: "made_up_key", rule: "Refund to bank within 48 hours.", evidence: "Refunds go back to your bank account within 48 hours", internal: false },
          { key: "late_delivery", rule: 42 },
        ],
        other_rules: [],
        faqs: [{ q: "How long do refunds take?", a: "Within 48 hours.", evidence: "within 48 hours" }],
        tone: { summary: "ignored for documents" },
      }),
    ];
    let calls = 0;
    const llm: LlmCall = async (messages) => {
      expect(messages[0]!.content).toContain("refund_request");
      return replies[calls++]!;
    };
    const x = await extractFromText({ kind: "document", text: doc, businessName: "Carlot", situations: SITUATIONS, redactions: 0, llm });
    expect(calls).toBe(2);
    expect(x.situations).toEqual([{ key: "refund_request", rule: "Accept returns within 3 days of delivery if unused.", evidence: "We accept returns within 3 days of delivery if the item is unused.", internal: false }]);
    expect(x.other_rules).toEqual([{ title: "made up key", rule: "Refund to bank within 48 hours.", evidence: "Refunds go back to your bank account within 48 hours", internal: false }]);
    expect(x.faqs).toEqual([{ q: "How long do refunds take?", a: "Within 48 hours." }]);
    expect(x.tone).toBeNull();
    expect(x.stats).toMatchObject({ chunks: 1, dropped_unverified: 1, model_calls: 2, truncated: false });
  });

  it("gives up after two non-JSON replies (so the job retries later)", async () => {
    await expect(extractFromText({ kind: "document", text: doc, businessName: "X", situations: SITUATIONS, redactions: 0, llm: async () => "nope" })).rejects.toThrow(/did not return JSON/);
  });
});

describe("mergeProfile", () => {
  const ext = (over: Partial<DocumentExtraction>): DocumentExtraction => ({
    kind: "document", situations: [], other_rules: [], faqs: [], tone: null,
    stats: { chunks: 1, dropped_unverified: 0, redactions: 0, model_calls: 1, truncated: false }, ...over,
  });
  const situations = [...SITUATIONS.map((s) => ({ ...s, is_supporting: false })), { key: "greeting", situation: "Greeting", capture: "", is_supporting: true }];

  it("builds cards, de-duplicates across documents, and maps coverage", () => {
    const rule = { key: "refund_request", rule: "Returns within 3 days.", evidence: "returns within 3 days", internal: false };
    const r = mergeProfile({
      situations,
      formKeys: new Set(["payment_methods"]),
      docs: [
        { id: "d1", name: "returns.pdf", extraction: ext({ situations: [rule], other_rules: [{ title: "Cost price", rule: "Our cost is ₦5,000.", evidence: "cost ₦5,000", internal: true }], faqs: [{ q: "Refund time?", a: "48h" }] }) },
        { id: "d2", name: "chat.txt", extraction: ext({ kind: "chat", situations: [rule, { key: "late_delivery", rule: "Apologise and give a new date.", evidence: "so sorry", internal: false }], faqs: [{ q: "refund time?", a: "dup" }], tone: { summary: "Warm, uses Pidgin", formality: "casual", languages: ["English", "Pidgin"], emoji: "light", greetings: ["Good morning dear"], phrases: [] } }) },
      ],
    });
    expect(r.cards.map((c) => [c.situation_key, c.source_ref, c.visibility])).toEqual([
      ["refund_request", "d1", "public"],
      [null, "d1", "internal"],
      ["late_delivery", "d2", "public"],
    ]);
    expect(r.cards[0]!.title).toBe("Customer wants money back");
    expect(r.faqs).toEqual([{ q: "Refund time?", a: "48h" }]);
    expect(r.tone?.summary).toContain("Warm, uses Pidgin");
    expect(r.tone?.profile.source).toBe("chat.txt");
    expect(r.coverage).toEqual({
      refund_request: { status: "covered", reason: "From returns.pdf" },
      late_delivery: { status: "partial", reason: "Seen in chat.txt — confirm it's your rule" },
      payment_methods: { status: "covered", reason: "Your answer in setup" },
    });
  });
});

describe("extractText", () => {
  it("reads text files and rejects images with a reason", async () => {
    expect(await extractText("txt", Buffer.from("﻿hello"))).toEqual({ ok: true, text: "hello" });
    expect(await extractText("image", Buffer.from([1, 2, 3]))).toMatchObject({ ok: false });
  });

  it("reads a PDF's text layer", async () => {
    const r = await extractText("pdf", minimalPdf("Refunds within 3 days of delivery. Customer pays return fee."));
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.text).toContain("Refunds within 3 days");
  });
});

/** A tiny valid one-page PDF with a text layer (offsets computed so the xref is exact). */
function minimalPdf(line: string): Buffer {
  const stream = `BT /F1 12 Tf 40 700 Td (${line}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
