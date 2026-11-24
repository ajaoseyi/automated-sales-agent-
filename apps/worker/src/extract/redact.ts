/**
 * Privacy before any model call (brief: "strip customer phone numbers and
 * names"). Phone numbers, emails and bank account numbers are replaced in every
 * document. WhatsApp chats also get their participants renamed to neutral labels,
 * and those names are replaced wherever they appear in message text.
 */

export const PATTERNS: [RegExp, string][] = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL]"],
  // Nigerian mobiles (+234 / 234 / 0 then 7/8/9 + 0/1) with optional spaces or dashes.
  [/(?:\+?234[\s-]?|\b0)[789][01]\d(?:[\s-]?\d){7}\b/g, "[PHONE]"],
  // Other international numbers: + then 9–15 digits.
  [/\+\d(?:[\s-]?\d){8,14}\b/g, "[PHONE]"],
  // 10-digit NUBAN bank account numbers.
  [/\b\d{10}\b/g, "[ACCOUNT_NUMBER]"],
];

export function redactText(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const [re, label] of PATTERNS) {
    out = out.replace(re, () => {
      count++;
      return label;
    });
  }
  return { text: out, count };
}

export interface ChatMessageLine {
  sender: string;
  body: string;
}

// "[12/03/2024, 14:05:09] Name: msg" (iOS) or "12/03/2024, 14:05 - Name: msg" (Android).
const LINE = /^‎?\[?(\d{1,2}\/\d{1,2}\/\d{2,4}),? (\d{1,2}:\d{2}(?::\d{2})?(?:\s?[APap][Mm])?)\]?(?: -)? ([^:]{1,60}): (.*)$/;

/** Parse a WhatsApp "Export chat" text file. Lines that don't start a message continue the previous one. */
export function parseWhatsApp(text: string): ChatMessageLine[] {
  const out: ChatMessageLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[‎‏]/g, "");
    const m = LINE.exec(line);
    if (m) out.push({ sender: m[3]!.trim(), body: m[4]! });
    else if (out.length && line.trim()) out[out.length - 1]!.body += "\n" + line;
  }
  return out.filter((m) => !/^(<Media omitted>|image omitted|Messages and calls are end-to-end encrypted)/i.test(m.body.trim()));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Rename chat participants. A sender whose name contains the business name (or
 * agent name) becomes "Business"; everyone else becomes "Customer 1", "Customer 2"…
 * If no sender matches, they become "Person A/B…" and the model is told to work
 * out which one is the business from context.
 */
export function anonymiseChat(messages: ChatMessageLine[], hints: string[]): { transcript: string; businessKnown: boolean; count: number } {
  const names = [...new Set(messages.map((m) => m.sender))];
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const hintNorm = hints.map(norm).filter((h) => h.length >= 3);
  const isBusiness = (n: string) => hintNorm.some((h) => norm(n).includes(h) || h.includes(norm(n)));
  const businessKnown = names.some(isBusiness);

  const alias = new Map<string, string>();
  let c = 0;
  names.forEach((n, i) => {
    if (businessKnown) alias.set(n, isBusiness(n) ? "Business" : `Customer ${++c}`);
    else alias.set(n, `Person ${String.fromCharCode(65 + (i % 26))}`);
  });

  // Replace participant names (full name and first name) inside message bodies too.
  let count = 0;
  const swaps: [RegExp, string][] = [];
  for (const [n, a] of alias) {
    if (a === "Business") continue;
    const parts = [n, n.split(/\s+/)[0]!].filter((p) => p.length >= 3 && !/^\+?\d/.test(p));
    for (const p of new Set(parts)) swaps.push([new RegExp(`\\b${escapeRe(p)}\\b`, "gi"), a]);
  }
  const lines = messages.map((m) => {
    let body = m.body;
    for (const [re, a] of swaps) body = body.replace(re, () => (count++, a));
    return `${alias.get(m.sender)}: ${body}`;
  });
  return { transcript: lines.join("\n"), businessKnown, count: count + names.filter((n) => alias.get(n) !== "Business").length };
}
