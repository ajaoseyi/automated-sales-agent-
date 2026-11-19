import type { ToolSpec } from "@sa/llm";
import type { BuiltinResult, BuiltinTool } from "./booking";

/**
 * Built-in "send_photos" tool. The model picks what to show; the photos go out
 * after its text reply (see agent-turn). Two sources:
 *  - photos the owner uploaded for a product in the dashboard, by product name;
 *  - image URLs that one of the business's own MCP tools returned this turn.
 *    Only URLs seen verbatim in a tool result are accepted, so the model can't
 *    send an address it made up or one a customer typed.
 */

export const PHOTOS_TOOL = "send_photos";
export const MAX_PHOTOS_PER_TURN = 6;

export interface ProductPhotos {
  /** Product name, plus variant when there is one: what the model passes back. */
  label: string;
  imageIds: string[];
}

export type PhotoRef = { kind: "stored"; imageId: string; caption: string } | { kind: "link"; url: string; caption: string };

/**
 * WhatsApp only takes JPEG/PNG. Image CDNs asked for "auto" format may answer
 * Meta's fetcher with WebP or AVIF, so pin them to JPEG. Other URLs pass as-is.
 */
export function jpegUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname === "res.cloudinary.com" && u.pathname.includes("/image/upload/")) {
      const [head, rest] = u.pathname.split("/image/upload/") as [string, string];
      const parts = rest.split("/");
      const first = parts[0]!;
      // First segment is a transformation (has "_" options like w_1280) unless it's a version (v123) or the public id.
      if (/(^|,)[a-z]{1,3}_/.test(first) && !/^v\d+$/.test(first)) {
        const opts = first.split(",").filter((o) => !o.startsWith("f_"));
        parts[0] = ["f_jpg", ...opts].join(",");
      } else parts.unshift("f_jpg");
      u.pathname = `${head}/image/upload/${parts.join("/")}`;
      return u.toString();
    }
    if (u.hostname === "images.unsplash.com") {
      const auto = (u.searchParams.get("auto") ?? "").split(",").filter((a) => a && a !== "format");
      if (auto.length) u.searchParams.set("auto", auto.join(","));
      else u.searchParams.delete("auto");
      u.searchParams.set("fm", "jpg");
      return u.toString();
    }
  } catch {
    /* not a URL; validated elsewhere */
  }
  return url;
}

/** https URLs in a tool result, minus trailing punctuation and JSON quoting. */
export function extractUrls(text: string): string[] {
  return [...text.matchAll(/https:\/\/[^\s"'<>`\\]+/g)].map((m) => m[0].replace(/[),.;:!?\]}]+$/, ""));
}

export function photosTool(catalog: ProductPhotos[], opts: { allowUrls: boolean }): BuiltinTool<BuiltinResult> {
  const byLabel = new Map(catalog.map((p) => [p.label.toLowerCase(), p]));
  let sent = 0;
  const properties: Record<string, unknown> = {};
  if (catalog.length) {
    properties.product = {
      type: "string",
      enum: catalog.map((p) => p.label),
      description: "Send the photos uploaded for this product.",
    };
  }
  if (opts.allowUrls) {
    properties.image_urls = {
      type: "array",
      items: { type: "string" },
      maxItems: 4,
      description: "Image URLs exactly as they appeared in a lookup tool result this turn.",
    };
  }
  properties.caption = { type: "string", description: "Optional short caption, e.g. the product name and price." };

  const spec: ToolSpec = {
    name: PHOTOS_TOOL,
    description:
      "Send photos to the customer on WhatsApp. Use it when they ask to see a product or when a picture helps them decide. " +
      "The photos are delivered right after your text reply, so write the reply as if they're on the way (e.g. 'Here are some pictures 👇🏾').",
    parameters: { type: "object", properties },
  };

  return {
    exposed: PHOTOS_TOOL,
    spec,
    run(args, ctx) {
      const caption = typeof args.caption === "string" ? args.caption.trim().slice(0, 300) : "";
      const refs: PhotoRef[] = [];
      if (args.product != null && args.product !== "") {
        const p = byLabel.get(String(args.product).toLowerCase());
        if (!p) return { ok: false, text: `No photos for "${String(args.product)}". Products with photos: ${catalog.map((c) => c.label).join(", ") || "none"}.` };
        for (const imageId of p.imageIds) refs.push({ kind: "stored", imageId, caption: refs.length ? "" : caption || p.label });
      }
      const urls = Array.isArray(args.image_urls) ? args.image_urls.filter((u): u is string => typeof u === "string") : [];
      if (urls.length && !opts.allowUrls) return { ok: false, text: "image_urls isn't available; send a product's photos instead." };
      for (const raw of urls.slice(0, 4)) {
        const url = raw.trim();
        if (!ctx?.seenUrls.has(url)) return { ok: false, text: `${url} didn't come from a lookup tool this turn. Only send image URLs exactly as a tool returned them.` };
        refs.push({ kind: "link", url: jpegUrl(url), caption: refs.length ? "" : caption });
      }
      if (!refs.length) return { ok: false, text: "Pass a product or image_urls." };

      const room = MAX_PHOTOS_PER_TURN - sent;
      if (room <= 0) return { ok: false, text: `Already sending ${MAX_PHOTOS_PER_TURN} photos this turn; that's the limit.` };
      const images = refs.slice(0, room);
      sent += images.length;
      return {
        ok: true,
        images,
        text:
          `${images.length} photo${images.length === 1 ? "" : "s"} will be sent right after your reply` +
          `${refs.length > images.length ? ` (${refs.length - images.length} left out: limit is ${MAX_PHOTOS_PER_TURN} per reply)` : ""}. ` +
          "Don't paste image links in your reply.",
      };
    },
  };
}

/** Prompt lines for the photos tool. */
export function photosPromptSection(catalog: ProductPhotos[], allowUrls: boolean): string {
  return [
    "\n## Photos",
    `You can send pictures with ${PHOTOS_TOOL}. When the customer asks to see something, send the photos; don't hand over just because they asked for pictures.`,
    catalog.length ? `- Uploaded photos (pass the name as product): ${catalog.map((p) => p.label).join(", ")}.` : "",
    allowUrls
      ? "- For anything without uploaded photos, look it up with the business's tools first (the one that returns a single item's details, e.g. by its id), " +
        "then pass the image URLs from that result in image_urls, exactly as returned. Do this before telling the customer there are no pictures."
      : "",
    "- Only if there's still no photo of what they asked for, say so honestly and describe it from the facts above instead.",
  ]
    .filter(Boolean)
    .join("\n");
}
