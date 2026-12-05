"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { NEW_BUSINESS_SITE_KEY, NEW_BUSINESS_SITE_TTL_MS, SITE_FIELDS, siteHref, type SiteField, type SiteFields } from "@/lib/website";
import type { SiteImport } from "@/lib/website-import";
import { previewWebsite } from "../actions";

const LABEL: Record<SiteField, string> = {
  name: "Business name",
  category: "Category",
  about: "About",
  vision: "Vision",
  mission: "Mission",
  where_when: "Where and when",
  instagram: "Instagram",
  cac_number: "CAC number",
};

type Input = HTMLInputElement | HTMLTextAreaElement;

/**
 * Set a field's value the way typing would, so controlled fields (Where and
 * when) update their React state too.
 */
function setValue(el: Input, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.classList.add("prefilled");
}

/**
 * "Fill from your website" on the Basics step. Reads the site on the server and
 * drops what it found into the empty fields of the surrounding form; fields the
 * owner already wrote are kept unless they choose to replace them. Nothing is
 * saved until the form is.
 *
 * A site already read on "Create your business" (same address, this tab) is
 * applied on first load instead of being read again.
 */
export function WebsiteImport(props: { businessId: string; initial: string; agent: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState(props.initial);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<{ filled: SiteField[]; kept: SiteField[]; fields: SiteFields; pages: number; via: "ai" | "rules" }>();
  const [pending, start] = useTransition();

  const field = (key: SiteField) => {
    const el = ref.current?.closest("form")?.elements.namedItem(key);
    return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
  };

  const apply = (result: SiteImport) => {
    const { fields, pages, via, website } = result;
    setUrl(website);
    const filled: SiteField[] = [];
    const kept: SiteField[] = [];
    for (const key of SITE_FIELDS) {
      const value = fields[key];
      const el = field(key);
      if (!value || !el) continue;
      if (el.value.trim() && el.value.trim() !== value) kept.push(key);
      else if (!el.value.trim()) {
        setValue(el, value);
        filled.push(key);
      }
    }
    if (!filled.length && !kept.length) return setError("We read the site but couldn't find details to fill in. Fill the form in by hand.");
    setDone({ filled, kept, fields, pages: pages.length, via });
    field(filled[0] ?? kept[0]!)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const run = () =>
    start(async () => {
      setError(undefined);
      setDone(undefined);
      const r = await previewWebsite(props.businessId, url);
      if (r.error || !r.result) return setError(r.error ?? "Couldn't read that website.");
      apply(r.result);
    });

  // Hand-off from "Create your business": use it once, then forget it.
  useEffect(() => {
    let saved: (SiteImport & { at?: number }) | undefined;
    try {
      const raw = sessionStorage.getItem(NEW_BUSINESS_SITE_KEY);
      if (!raw) return;
      sessionStorage.removeItem(NEW_BUSINESS_SITE_KEY);
      saved = JSON.parse(raw);
    } catch {
      return;
    }
    const initial = siteHref(props.initial);
    if (!saved?.fields || !initial || siteHref(saved.website) !== initial) return;
    if (!saved.at || Date.now() - saved.at > NEW_BUSINESS_SITE_TTL_MS) return;
    apply(saved);
    // Runs once on mount; apply only touches the form and local state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const replaceKept = () => {
    if (!done) return;
    for (const key of done.kept) {
      const el = field(key);
      if (el && done.fields[key]) setValue(el, done.fields[key]);
    }
    setDone({ ...done, filled: [...done.filled, ...done.kept], kept: [] });
  };

  const names = (keys: SiteField[]) => keys.map((k) => LABEL[k]).join(", ");

  return (
    <div ref={ref} className="stack-sm">
      <div className="field">
        <label htmlFor="website">Website</label>
        <div className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
          <input
            id="website"
            name="website"
            type="text"
            inputMode="url"
            autoComplete="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              // Enter here means "read my site", not "save the step".
              if (e.key === "Enter") {
                e.preventDefault();
                if (url.trim() && !pending) run();
              }
            }}
            placeholder="yourshop.com"
            maxLength={300}
            aria-describedby="website-hint"
            style={{ flex: 1, minWidth: 0 }}
          />
          <button type="button" className="secondary small-button" onClick={run} disabled={pending || !url.trim()} style={{ flex: "none" }}>
            {pending ? "Reading site…" : "Fill from website"}
          </button>
        </div>
        <p id="website-hint" className="hint">
          {pending ? `${props.agent} is reading your home, about and contact pages. This can take up to a minute.` : `${props.agent} reads your site and fills in the empty fields below. Check them before you save.`}
        </p>
      </div>
      {error && <p className="notice warn" role="alert">{error}</p>}
      {done && (
        <div className="notice ok" role="status">
          <div className="stack-sm" style={{ gap: 6 }}>
            <span>
              {done.filled.length ? <><strong>Filled from {done.pages} page{done.pages === 1 ? "" : "s"}:</strong> {names(done.filled)}.</> : <strong>Nothing new to fill.</strong>}{" "}
              {done.via === "rules" && "Read without AI, so only the basics were found."} Review them, then save.
            </span>
            {done.kept.length > 0 && (
              <span className="row" style={{ gap: 10 }}>
                <span>Kept what you already wrote in {names(done.kept)}.</span>
                <button type="button" className="secondary small-button" onClick={replaceKept}>Use the website&apos;s version</button>
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
