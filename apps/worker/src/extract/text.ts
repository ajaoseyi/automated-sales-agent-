/**
 * Turn an uploaded file into plain text. Pure JS libraries only (no native
 * builds, no shelling out), so it runs the same on Windows dev and the VPS.
 */
export type TextResult = { ok: true; text: string } | { ok: false; reason: string };

/** Below this many characters of real text a PDF is treated as scanned. */
const MIN_PDF_CHARS = 40;

export async function extractText(type: string, bytes: Buffer): Promise<TextResult> {
  switch (type) {
    case "txt":
    case "csv":
    case "whatsapp":
      return { ok: true, text: bytes.toString("utf8").replace(/^﻿/, "") };
    case "pdf": {
      const { extractText: pdfText, getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(new Uint8Array(bytes));
      const { text } = await pdfText(pdf, { mergePages: true });
      const clean = String(text).replace(/[ \t]+\n/g, "\n").trim();
      if (clean.replace(/\s/g, "").length < MIN_PDF_CHARS)
        return { ok: false, reason: "This PDF has no readable text (it looks scanned). Type the key points into the situation answers instead." };
      return { ok: true, text: clean };
    }
    case "docx": {
      const mammoth = await import("mammoth");
      const { value } = await (mammoth.default ?? mammoth).extractRawText({ buffer: bytes });
      const clean = value.trim();
      if (!clean) return { ok: false, reason: "This Word document has no text in it." };
      return { ok: true, text: clean };
    }
    case "image":
      return { ok: false, reason: "Images can't be read yet. Type the key points into the situation answers instead." };
    default:
      return { ok: false, reason: `Files of type "${type}" can't be read.` };
  }
}
