// Pure helpers for "Fill from your website" (no network, no server-only), so they can be tested.

/** The Basics fields a website can fill. Keys match the form's input names. */
export const SITE_FIELDS = ["name", "category", "about", "vision", "mission", "where_when", "instagram", "cac_number"] as const;
export type SiteField = (typeof SITE_FIELDS)[number];
export type SiteFields = Partial<Record<SiteField, string>>;

/** Same limits as the Basics form, so a prefilled value always saves. */
export const SITE_FIELD_MAX: Record<SiteField, number> = {
  name: 120,
  category: 80,
  about: 2000,
  vision: 600,
  mission: 600,
  where_when: 1500,
  instagram: 60,
  cac_number: 40,
};

/** "shop.ng" → "https://shop.ng/". Throws on anything that isn't a plain web address. */
export function normalizeSiteUrl(raw: string): URL {
  let s = raw.trim();
  if (!s) throw new Error("Enter your website address.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new Error("That isn't a valid web address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Use a web address starting with https://");
  if (url.username || url.password) throw new Error("Remove the username and password from the address.");
  if (!url.hostname.includes(".")) throw new Error("That isn't a valid web address.");
  url.hash = "";
  return url;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", copy: "©", reg: "®", trade: "™" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const clean = (s: string) => decodeEntities(s).replace(/\s+/g, " ").trim();

/** Readable page text: drops scripts, styles, nav chrome and tags; keeps line breaks between blocks. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|svg|template|iframe|head)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/header|\/footer|\/address)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .split("\n")
    .map((l) => l.replace(/[ \t\f\v ]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? "") : undefined;
}

export interface PageFacts {
  title?: string;
  description?: string;
  siteName?: string;
  /** Absolute same-site links with their anchor text. */
  links: { url: string; text: string }[];
  instagram?: string;
}

/** Metadata and links from one page. */
export function pageFacts(raw: string, base: URL): PageFacts {
  const facts: PageFacts = { links: [] };
  // Markup inside scripts and comments isn't on the page (and is often a template).
  const html = raw.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, " ");
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (title) facts.title = clean(title[1]!);
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = (attr(tag, "property") ?? attr(tag, "name") ?? "").toLowerCase();
    const content = attr(tag, "content");
    if (!content) continue;
    if ((key === "description" || key === "og:description") && !facts.description) facts.description = clean(content);
    if (key === "og:site_name" || key === "application-name") facts.siteName ??= clean(content);
  }
  const seen = new Set<string>();
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(m[1]!, "href");
    if (!href) continue;
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    const ig = instagramHandle(u);
    if (ig) facts.instagram ??= ig;
    if ((u.protocol !== "https:" && u.protocol !== "http:") || sameSite(u, base) === false) continue;
    u.hash = "";
    if (seen.has(u.href)) continue;
    seen.add(u.href);
    facts.links.push({ url: u.href, text: clean(m[2]!.replace(/<[^>]+>/g, " ")) });
  }
  return facts;
}

const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, "");
const sameSite = (a: URL, b: URL) => bareHost(a.hostname) === bareHost(b.hostname);

const IG_RESERVED = new Set(["p", "reel", "reels", "explore", "stories", "accounts", "tv", "share"]);
function instagramHandle(u: URL): string | undefined {
  if (!/(^|\.)instagram\.com$/i.test(u.hostname)) return undefined;
  const handle = u.pathname.split("/").filter(Boolean)[0];
  if (!handle || IG_RESERVED.has(handle.toLowerCase()) || !/^[a-z0-9._]{1,30}$/i.test(handle)) return undefined;
  return `@${handle}`;
}

// Pages most likely to hold the Basics details, best first.
const PAGE_HINTS: [RegExp, number][] = [
  [/about|who-?we-?are|our-?story|story|company/i, 5],
  [/contact|location|find-?us|visit|store-?locator|stores?\b|branches/i, 4],
  [/mission|vision|values/i, 4],
  [/faq|help|shipping|delivery/i, 2],
];
const SKIP = /\.(pdf|jpe?g|png|gif|webp|svg|zip|mp4|mp3|docx?|xlsx?)$|\/(cart|checkout|login|signin|sign-in|register|account|wp-admin|wp-login|cdn-cgi)\b|\/(products?|collections?|shop|blog|tag|category)\/./i;

/** Up to `max` extra pages worth reading after the home page. */
export function pickPages(links: PageFacts["links"], home: URL, max = 4): string[] {
  const scored = links
    .filter((l) => {
      const u = new URL(l.url);
      return !SKIP.test(u.pathname) && u.pathname.replace(/\/+$/, "") !== home.pathname.replace(/\/+$/, "") && !u.search;
    })
    .map((l) => {
      const hay = `${new URL(l.url).pathname} ${l.text}`;
      return { url: l.url, score: Math.max(0, ...PAGE_HINTS.map(([re, s]) => (re.test(hay) ? s : 0))) };
    })
    .filter((l) => l.score > 0)
    .sort((a, b) => b.score - a.score);
  return [...new Set(scored.map((l) => l.url))].slice(0, max);
}

/** Nigerian CAC registration number (RC / BN / IT), as written on many footers. */
export function findCac(text: string): string | undefined {
  const m = text.match(/\b(RC|BN|IT)\s*(?:No\.?|Number|#)?\s*[:\-–]?\s*(\d{4,8})\b/i);
  return m ? `${m[1]!.toUpperCase()}-${m[2]}` : undefined;
}

/** Trim, drop empties and anything over the form's limit (cut at a sentence when possible). */
export function cleanSiteFields(raw: unknown): SiteFields {
  const out: SiteFields = {};
  if (!raw || typeof raw !== "object") return out;
  for (const key of SITE_FIELDS) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v !== "string") continue;
    let s = key === "where_when" || key === "about" ? v.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() : v.replace(/\s+/g, " ").trim();
    if (!s || /^(n\/?a|none|unknown|null|not (stated|found|given))\.?$/i.test(s)) continue;
    const max = SITE_FIELD_MAX[key];
    if (s.length > max) {
      const cut = s.slice(0, max);
      const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(".\n"));
      s = (stop > max * 0.5 ? cut.slice(0, stop + 1) : cut).trim();
    }
    if (key === "instagram") s = s.startsWith("@") ? s : `@${s.replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/\/.*$/, "")}`;
    out[key] = s;
  }
  return out;
}

/** What we can tell without a model: name, a description and links. */
export function fieldsWithoutAi(home: PageFacts, text: string): SiteFields {
  const name = home.siteName ?? home.title?.split(/\s[|\-–—:·]\s/)[0];
  return cleanSiteFields({ name, about: home.description, instagram: home.instagram, cac_number: findCac(text) });
}

/** The site's address in one standard form, or undefined if it isn't a web address. */
export function siteHref(raw: string | null | undefined): string | undefined {
  if (!raw?.trim()) return undefined;
  try {
    return normalizeSiteUrl(raw).href;
  } catch {
    return undefined;
  }
}

/**
 * sessionStorage key for a website read on "Create your business", handed to
 * the Basics step so the site isn't read twice.
 */
export const NEW_BUSINESS_SITE_KEY = "sa:new-business-site";
/** How long that hand-off stays usable. */
export const NEW_BUSINESS_SITE_TTL_MS = 60 * 60 * 1000;
