"use client";
import { useRef, useState, useTransition } from "react";
import { NEW_BUSINESS_SITE_KEY } from "@/lib/website";
import { previewNewBusinessSite } from "./actions";

/** Set a field's value the way typing would, so controlled fields (Category) update too. */
function setValue(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.classList.add("prefilled");
}

/**
 * Website field on "Create your business". Reading the site fills the empty
 * name and category here; everything else it found is kept in this tab and
 * filled into the Basics step once the business exists. Nothing is saved
 * until the form is submitted (and then only the address).
 */
export function WebsiteStart() {
  const ref = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [pending, start] = useTransition();

  const input = (name: string) => {
    const el = ref.current?.closest("form")?.elements.namedItem(name);
    return el instanceof HTMLInputElement ? el : null;
  };

  const run = () =>
    start(async () => {
      setError(undefined);
      setNote(undefined);
      const r = await previewNewBusinessSite(url);
      if (r.error || !r.result) return setError(r.error ?? "Couldn't read that website.");
      const { fields, website } = r.result;
      setUrl(website);
      const filled: string[] = [];
      for (const [key, label] of [["name", "business name"], ["category", "category"]] as const) {
        const el = input(key);
        const value = fields[key];
        if (el && value && !el.value.trim()) {
          setValue(el, value);
          filled.push(label);
        }
      }
      const rest = Object.keys(fields).filter((k) => k !== "name" && k !== "category").length;
      if (!filled.length && !rest) return setError("We read the site but couldn't find details to fill in. You can still create the business and fill it in by hand.");
      try {
        sessionStorage.setItem(NEW_BUSINESS_SITE_KEY, JSON.stringify({ ...r.result, at: Date.now() }));
      } catch {
        // Storage blocked: Basics can still read the site again.
      }
      setNote(
        [
          filled.length ? `Filled in the ${filled.join(" and ")}.` : "",
          rest ? `Found ${rest} more detail${rest === 1 ? "" : "s"} for the next page. You'll check them before anything is saved.` : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    });

  return (
    <div ref={ref} className="stack-sm">
      <div className="field">
        <label htmlFor="website">Website <span className="muted" style={{ fontWeight: 400 }}>(optional)</span></label>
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
              // Enter here means "read my site", not "create the business".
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
          {pending ? "Reading your home, about and contact pages. This can take up to a minute." : "Have a website? We'll use it to fill in your details."}
        </p>
      </div>
      {error && <p className="notice warn" role="alert">{error}</p>}
      {note && <p className="notice ok" role="status">{note}</p>}
    </div>
  );
}
