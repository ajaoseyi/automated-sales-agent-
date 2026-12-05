import { describe, expect, it } from "vitest";
import { cleanSiteFields, fieldsWithoutAi, findCac, htmlToText, normalizeSiteUrl, pageFacts, pickPages, siteHref } from "../lib/website";

const HOME = new URL("https://www.kemis.ng/");
const HTML = `<!doctype html><html><head><title>Kemi's Closet | Lagos fashion</title>
<meta name="description" content="Ready-to-wear Ankara for busy women &amp; their daughters.">
<meta property="og:site_name" content="Kemi&#39;s Closet">
<script>var x = "<a href='/evil'>";</script><style>.a{}</style></head>
<body><nav><a href="/about-us">About us</a> <a href="https://kemis.ng/contact">Contact</a> <a href="/products/wrap-dress">Wrap dress</a>
<a href="/cart">Cart</a> <a href="https://other.com/about">Partner</a> <a href="https://instagram.com/kemiscloset/">IG</a> <a href="#top">Top</a></nav>
<p>We sell dresses.<br>Shop 14, Balogun Market</p><footer>RC 1234567 &copy; 2026</footer></body></html>`;

describe("normalizeSiteUrl", () => {
  it("adds https and drops the hash", () => expect(normalizeSiteUrl(" kemis.ng/#x ").href).toBe("https://kemis.ng/"));
  it.each(["", "ftp://kemis.ng", "localhost", "https://u:p@kemis.ng"])("rejects %j", (s) => expect(() => normalizeSiteUrl(s)).toThrow());
});

describe("pageFacts", () => {
  const f = pageFacts(HTML, HOME);
  it("reads metadata", () => {
    expect(f.siteName).toBe("Kemi's Closet");
    expect(f.description).toBe("Ready-to-wear Ankara for busy women & their daughters.");
    expect(f.instagram).toBe("@kemiscloset");
  });
  it("keeps same-site links only", () => {
    expect(f.links.map((l) => l.url)).toEqual(["https://www.kemis.ng/about-us", "https://kemis.ng/contact", "https://www.kemis.ng/products/wrap-dress", "https://www.kemis.ng/cart", "https://www.kemis.ng/"]);
  });
  it("picks about and contact pages, not product or cart pages", () => {
    expect(pickPages(f.links, HOME)).toEqual(["https://www.kemis.ng/about-us", "https://kemis.ng/contact"]);
  });
});

describe("htmlToText", () => {
  it("drops scripts and keeps block breaks", () => {
    const t = htmlToText(HTML);
    expect(t).not.toContain("evil");
    expect(t).toContain("We sell dresses.\nShop 14, Balogun Market");
  });
});

describe("findCac", () => {
  it.each([["RC 1234567", "RC-1234567"], ["Reg: rc-123456", "RC-123456"], ["BN No. 98765", "BN-98765"], ["no number", undefined]])("%s", (s, out) => expect(findCac(s)).toBe(out));
});

describe("cleanSiteFields", () => {
  it("trims, drops placeholders and unknown keys, normalises instagram", () => {
    expect(cleanSiteFields({ name: "  Kemi ", vision: "N/A", instagram: "https://instagram.com/kemi/", other: "x", mission: 3 })).toEqual({ name: "Kemi", instagram: "@kemi" });
  });
  it("cuts long text at a sentence within the form limit", () => {
    const about = `${"We sell dresses. ".repeat(150)}`;
    const out = cleanSiteFields({ about }).about!;
    expect(out.length).toBeLessThanOrEqual(2000);
    expect(out.endsWith(".")).toBe(true);
  });
});

describe("fieldsWithoutAi", () => {
  it("uses site name, description, instagram and CAC", () => {
    expect(fieldsWithoutAi(pageFacts(HTML, HOME), htmlToText(HTML))).toEqual({
      name: "Kemi's Closet",
      about: "Ready-to-wear Ankara for busy women & their daughters.",
      instagram: "@kemiscloset",
      cac_number: "RC-1234567",
    });
  });
});

describe("siteHref", () => {
  it("gives the same address however it was typed", () => {
    expect(siteHref("shop.ng")).toBe("https://shop.ng/");
    expect(siteHref(" https://shop.ng/#top ")).toBe("https://shop.ng/");
  });
  it("is undefined for blanks and non-addresses", () => {
    expect(siteHref("")).toBeUndefined();
    expect(siteHref(undefined)).toBeUndefined();
    expect(siteHref("not a site")).toBeUndefined();
  });
});
