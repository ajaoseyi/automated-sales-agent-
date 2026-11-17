// What uploads are allowed, checked by extension AND file signature (magic bytes).

export type DocType = "pdf" | "docx" | "txt" | "csv" | "image" | "whatsapp";

interface Rule { type: DocType; mime: string; magic?: (b: Buffer) => boolean }

const startsWith = (sig: number[]) => (b: Buffer) => sig.every((v, i) => b[i] === v);
const isZip = startsWith([0x50, 0x4b, 0x03, 0x04]);
/** Plain text: valid UTF-8 and no NUL bytes in the first 64 KB. */
const isText = (b: Buffer) => {
  const head = b.subarray(0, 65536);
  if (head.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head.length === b.length ? head : trimPartialUtf8(head));
    return true;
  } catch {
    return false;
  }
};
// Don't fail on a multi-byte character cut at the 64 KB boundary.
function trimPartialUtf8(b: Buffer) {
  let end = b.length;
  for (let i = 1; i <= 3 && end - i >= 0; i++) {
    const c = b[end - i]!;
    if ((c & 0xc0) === 0xc0) return b.subarray(0, end - i);
    if ((c & 0x80) === 0) break;
  }
  return b;
}

const RULES: Record<string, Rule> = {
  pdf: { type: "pdf", mime: "application/pdf", magic: startsWith([0x25, 0x50, 0x44, 0x46]) }, // %PDF
  docx: { type: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", magic: isZip },
  txt: { type: "txt", mime: "text/plain", magic: isText },
  csv: { type: "csv", mime: "text/csv", magic: isText },
  png: { type: "image", mime: "image/png", magic: startsWith([0x89, 0x50, 0x4e, 0x47]) },
  jpg: { type: "image", mime: "image/jpeg", magic: startsWith([0xff, 0xd8, 0xff]) },
  jpeg: { type: "image", mime: "image/jpeg", magic: startsWith([0xff, 0xd8, 0xff]) },
  webp: { type: "image", mime: "image/webp", magic: (b) => b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP" },
};

export const ALLOWED_EXTENSIONS = Object.keys(RULES);

/** WhatsApp "Export chat" text: lines like "[12/03/2024, 14:05:09] Name: msg" or "12/03/2024, 14:05 - Name: msg". */
export function looksLikeWhatsAppExport(text: string) {
  const lines = text.split(/\r?\n/).slice(0, 50);
  const re = /^‎?\[?\d{1,2}\/\d{1,2}\/\d{2,4},? \d{1,2}:\d{2}(?::\d{2})?(?:\s?[APap][Mm])?\]?(?: -)? [^:]{1,60}: /;
  return lines.filter((l) => re.test(l)).length >= 3;
}

export type Classified = { ok: true; type: DocType; mime: string; ext: string } | { ok: false; error: string };

export function classifyUpload(name: string, bytes: Buffer, opts: { maxBytes: number }): Classified {
  if (bytes.length === 0) return { ok: false, error: "The file is empty." };
  if (bytes.length > opts.maxBytes) return { ok: false, error: `The file is larger than ${Math.round(opts.maxBytes / 1024 / 1024)} MB.` };
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  const rule = RULES[ext];
  if (!rule) return { ok: false, error: `.${ext || "?"} files aren't supported. Use PDF, Word (.docx), TXT, CSV or an image.` };
  if (rule.magic && !rule.magic(bytes)) return { ok: false, error: `This doesn't look like a real .${ext} file.` };
  let type = rule.type;
  if (ext === "txt" && looksLikeWhatsAppExport(bytes.subarray(0, 65536).toString("utf8"))) type = "whatsapp";
  return { ok: true, type, mime: rule.mime, ext };
}
