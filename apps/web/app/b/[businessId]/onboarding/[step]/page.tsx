import Link from "next/link";
import { notFound } from "next/navigation";
import { Stepper, type StepItem } from "@/components/Stepper";
import { StepForm } from "@/components/StepForm";
import { coverageCounts } from "@sa/db";
import { koboToNairaInput } from "@/lib/money";
import { loadDraftProfile } from "@/lib/profile";
import { getProgress, isRequired, isStep, MIN_PROTOCOL_ANSWERS, nextStep, prevStep, requiredLeft, STEPS, TOTAL_REQUIRED, doneCount, type Progress, type StepKey } from "@/lib/onboarding";
import { McpConnections, loadMcp } from "../../connections/McpConnections";
import { canEdit, requireMember, tenant } from "@/lib/session";
import { finishOnboarding, saveBasics, saveHandoff, saveProducts, saveProtocols, saveZones } from "../actions";
import { DocumentsPanel } from "../_steps/DocumentsPanel";
import { FaqList, RefreshWhilePending, RemoveRule, ToneEditor } from "../_steps/ProfileControls";
import { llmAvailable } from "@/lib/llm";
import { ProductsEditor } from "../_steps/ProductsEditor";
import { ZonesEditor } from "../_steps/ZonesEditor";
import { WhereWhenField } from "../_steps/WhereWhenField";
import { WebsiteImport } from "../_steps/WebsiteImport";
import { whereWhenToText, type Day } from "@/lib/where-when";

export const dynamic = "force-dynamic";

const INTRO: Record<StepKey, (agent: string) => string> = {
  basics: () => "Tell your sales agent who you are. Customers see this when they ask about the business.",
  products: (a) => `What you sell and for how much. ${a} only quotes prices from this list or from a system you connect. Optional: you can add products later.`,
  delivery: (a) => `Where you deliver and what it costs, so ${a} can give customers a full total.`,
  protocols: () => "How you handle common situations. Optional, but every answer means fewer chats handed back to you.",
  handoff: (a) => `When ${a} should stop and hand the chat to a person, and who to alert.`,
  review: (a) => `Check everything is in place before ${a} goes live.`,
};

const SUB_TODO: Partial<Record<StepKey, string>> = { products: "Optional", protocols: "Optional", review: "Before going live" };

export default async function OnboardingStep({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; step: string }>;
  searchParams: Promise<{ photos?: string }>;
}) {
  const { businessId, step } = await params;
  const { photos } = await searchParams;
  if (!isStep(step)) notFound();
  const { role } = await requireMember(businessId);
  const readOnly = !canEdit(role);
  const base = `/b/${businessId}/onboarding`;

  const { business, progress } = await tenant(businessId, async (trx) => ({
    business: await trx.selectFrom("businesses").selectAll().where("id", "=", businessId).executeTakeFirstOrThrow(),
    progress: await getProgress(trx, businessId),
  }));
  const id = (business.identity ?? {}) as Record<string, string | undefined>;
  const agent = id.agent_name?.trim() || "your agent";
  const Agent = id.agent_name?.trim() || "Your agent";

  const steps: StepItem[] = STEPS.map((s) => {
    const status = s.key === step ? "current" : s.key !== "review" && progress.done[s.key] ? "done" : "todo";
    return { ...s, href: `${base}/${s.key}`, status, sub: status === "done" ? "Done" : status === "current" ? (s.key === "review" ? "Before going live" : "In progress") : SUB_TODO[s.key] ?? "Not started" };
  });
  const index = STEPS.findIndex((s) => s.key === step);
  const meta = STEPS[index]!;
  const back = prevStep(step);
  const formProps = { readOnly, backHref: back ? `${base}/${back}` : `/b/${businessId}`, nextHref: `${base}/${nextStep(step)}` };

  let body: React.ReactNode;
  switch (step) {
    case "basics": {
      const hours = (business.hours ?? {}) as Partial<Record<Day, string>>;
      body = (
        <StepForm action={saveBasics.bind(null, businessId)} {...formProps}>
          <section className="card">
            <div className="card-head"><div><h2>Start from your website</h2><p>Optional. Have a website? {Agent} can fill in this page from it.</p></div></div>
            <WebsiteImport businessId={businessId} agent={Agent} initial={id.website ?? ""} />
          </section>
          <section className="card">
            <div className="card-head"><div><h2>Business</h2><p>Customers see this when they ask about you.</p></div></div>
            <div className="grid-2">
              <Field id="name" label="Business name" required defaultValue={business.name} maxLength={120} />
              <Field id="category" label="Category" defaultValue={business.category} placeholder="e.g. Fashion & accessories" maxLength={80} />
            </div>
            <Area id="about" label="About the business" defaultValue={business.about} rows={3} maxLength={2000} hint="What you sell, who you sell to, and what makes you different." required />
            <div className="grid-2">
              <Area id="vision" label="Vision" defaultValue={business.vision} rows={2} maxLength={600} />
              <Area id="mission" label="Mission" defaultValue={business.mission} rows={2} maxLength={600} required />
            </div>
          </section>
          <section className="card">
            <div className="card-head"><div><h2>Where and when</h2></div></div>
            <WhereWhenField
              businessId={businessId}
              agent={Agent}
              readOnly={readOnly}
              initialText={business.where_when ?? whereWhenToText(business.locations, hours)}
              initial={{ locations: business.locations, hours }}
            />
          </section>
          <section className="card">
            <div className="card-head"><div><h2>Your sales agent</h2></div></div>
            <div className="grid-2">
              <Field id="agent_name" label="Agent name" required defaultValue={id.agent_name} placeholder="e.g. Tolu" maxLength={40} hint="The name the agent introduces itself with." />
              <Field id="instagram" label="Instagram" defaultValue={id.instagram} placeholder="@yourshop" maxLength={60} />
            </div>
            <Area id="greeting" label="Greeting" defaultValue={id.greeting} rows={2} maxLength={300} placeholder="Hello! Welcome to … How can I help you today?" />
            <div style={{ maxWidth: 360 }}>
              <Field id="cac_number" label="CAC registration number" defaultValue={id.cac_number} placeholder="RC-…" maxLength={40} hint="Optional. Used when customers ask if you're legit." mono />
            </div>
          </section>
        </StepForm>
      );
      break;
    }

    case "products": {
      const { rows, images, mcp } = await tenant(businessId, async (trx) => ({
        rows: await trx.selectFrom("products").select(["id", "name", "variant", "price_kobo", "in_stock", "description"]).orderBy("created_at").orderBy("name").execute(),
        images: await trx.selectFrom("product_images").select(["id", "product_id"]).orderBy("position").orderBy("created_at").execute(),
        mcp: await loadMcp(trx),
      }));
      // Set by saveProducts when the save added products: come back here so
      // photos can be attached before moving on.
      const added = Number(photos) || 0;
      const photoStage = added > 0 && !readOnly && rows.length > 0;
      body = (
        <div className="stack-lg">
        {/* Its own forms, so it sits outside the step form (forms can't nest). */}
        <details className="card" open={mcp.connections.length > 0}>
          <summary className="card-head" style={{ cursor: "pointer" }}>
            <div>
              <h2>Connect your product or order system</h2>
              <p>
                {mcp.connections.length
                  ? `${mcp.connections.length} connected. Turn on the tools ${Agent} may use.`
                  : `Optional. If your products already live in another system, connect it through MCP so ${Agent} checks stock and prices there. Then the table below can stay empty.`}
              </p>
            </div>
          </summary>
          <div className="stack">
            <McpConnections businessId={businessId} editor={!readOnly} connections={mcp.connections} tools={mcp.tools} />
          </div>
        </details>
        <StepForm action={saveProducts.bind(null, businessId)} {...formProps}>
          <ProductsEditor
            // Remount when the saved set changes so new rows pick up their ids;
            // a photo upload's refresh keeps the same key and unsaved edits.
            key={rows.map((p) => p.id).join()}
            readOnly={readOnly}
            agent={Agent}
            businessId={businessId}
            justAdded={photoStage ? added : 0}
            images={Object.fromEntries(rows.map((p) => [p.id, images.filter((i) => i.product_id === p.id).map((i) => i.id)]))}
            initial={rows.map((p) => ({ id: p.id, name: p.name, variant: p.variant ?? "", price: koboToNairaInput(p.price_kobo), in_stock: p.in_stock, description: p.description ?? "" }))}
          />
        </StepForm>
        </div>
      );
      break;
    }

    case "delivery": {
      const { rows, sample } = await tenant(businessId, async (trx) => ({
        rows: await trx.selectFrom("delivery_zones").select(["zone", "fee_kobo", "eta"]).orderBy("fee_kobo").execute(),
        sample: await trx.selectFrom("products").select(["name", "price_kobo"]).where("in_stock", "=", true).orderBy("created_at").executeTakeFirst(),
      }));
      body = (
        <StepForm action={saveZones.bind(null, businessId)} {...formProps}>
          <ZonesEditor
            readOnly={readOnly}
            agent={Agent}
            sample={sample ? { name: sample.name, priceKobo: Number(sample.price_kobo) } : null}
            initial={rows.map((z) => ({ zone: z.zone, fee: koboToNairaInput(z.fee_kobo), eta: z.eta ?? "" }))}
          />
        </StepForm>
      );
      break;
    }

    case "protocols": {
      const p = await tenant(businessId, (trx) => loadDraftProfile(trx));
      // Without a model the worker leaves answers as written, so don't claim they're being read.
      const aiOn = llmAvailable("CHAT");
      const cov = coverageCounts(p.coverage);
      const otherRules = p.docCards.filter((c) => !c.situation_key);
      const state = (key: string) => (p.answers.get(key) ? "answered" : p.docCards.some((c) => c.situation_key === key) ? "docs" : "open");
      const n = { answered: 0, docs: 0, open: 0 };
      p.situations.forEach((s) => n[state(s.key)]++);
      // Collapsed list with a counter; only the first core situation still open is expanded.
      const firstOpen = p.situations.find((s) => state(s.key) === "open" && !s.is_supporting)?.key;
      body = (
        <div className="stack-lg">
          <section className="card">
            <div className="card-head">
              <div><h2>Documents</h2><p>Upload anything you already have. {Agent} reads it and fills in situations for you.</p></div>
              <span className="chip chip-info">{p.docs.length} uploaded</span>
            </div>
            <DocumentsPanel businessId={businessId} readOnly={readOnly} maxMb={Number(process.env.MAX_UPLOAD_MB || 20)} docs={p.docs} />
          </section>

          <StepForm action={saveProtocols.bind(null, businessId)} {...formProps}>
            <section className="card situations-wrap" aria-labelledby="sit-h">
              <div className="card-head">
                <div><h2 id="sit-h">How you handle situations</h2><p>Write it the way you&apos;d explain it to a new sales assistant.</p></div>
              </div>
              <div className="stack-sm">
                <div className="progress-label">
                  <span>Answer at least {MIN_PROTOCOL_ANSWERS}, or upload a document</span>
                  <span className="mono" style={{ fontWeight: 600 }}>{cov.covered} / {cov.total} covered{cov.partial ? ` · ${cov.partial} to confirm` : ""}</span>
                </div>
                <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={cov.total} aria-valuenow={cov.covered} aria-label="Situations covered">
                  <span style={{ width: `${cov.total ? (cov.covered / cov.total) * 100 : 0}%` }} />
                </div>
              </div>
              <fieldset className="filters" aria-label="Show situations">
                <input type="radio" name="sit_filter" id="f-all" defaultChecked /><label htmlFor="f-all">All {p.situations.length}</label>
                <input type="radio" name="sit_filter" id="f-open" /><label htmlFor="f-open">Not answered · {n.open}</label>
                <input type="radio" name="sit_filter" id="f-answered" /><label htmlFor="f-answered">Answered · {n.answered}</label>
                {n.docs > 0 && <><input type="radio" name="sit_filter" id="f-docs" /><label htmlFor="f-docs">From documents · {n.docs}</label></>}
              </fieldset>
              <div className="situations">
                {p.situations.map((s) => {
                  const found = p.docCards.filter((c) => c.situation_key === s.key);
                  const status = p.coverage[s.key]?.status;
                  const st = state(s.key);
                  return (
                    <details key={s.key} id={`sit-${s.key}`} className="situation" data-state={st} open={s.key === firstOpen || undefined}>
                      <summary>
                        <span>{s.situation}</span>
                        {st === "answered" ? (
                          <span className="chip chip-ok">Answered</span>
                        ) : found.length ? (
                          <span className={`chip ${status === "partial" ? "chip-warn" : "chip-info"}`}>{status === "partial" ? "Seen in chat" : "From document"}</span>
                        ) : (
                          <span className="chip">Not answered</span>
                        )}
                      </summary>
                      <div className="situation-body">
                        {found.length > 0 && (
                          <div className="found">
                            <p><strong>Found in your documents.</strong> {Agent} follows this alongside anything you write below. If it&apos;s wrong, remove it or write the right answer below.</p>
                            <ul className="found-list">
                              {found.map((c) => (
                                <li key={c.id}>
                                  {c.rule_summary}
                                  {c.visibility === "internal" && <> <span className="chip">Internal · not told to customers</span></>}
                                  {!readOnly && <RemoveRule businessId={businessId} cardId={c.id} />}
                                  {c.evidence && <span className="evidence">{c.evidence}</span>}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        <label htmlFor={`answer_${s.key}`} className="question">{s.scenario_question}</label>
                        <textarea id={`answer_${s.key}`} name={`answer_${s.key}`} rows={3} maxLength={2000} defaultValue={p.answers.get(s.key) ?? ""} aria-describedby={p.readings.has(s.key) ? `reading_${s.key}` : undefined} />
                        {(() => {
                          const r = p.readings.get(s.key);
                          if (!r) return null;
                          if (r.pending)
                            return <p id={`reading_${s.key}`} className="reading pending">{aiOn ? `${Agent} is reading your answer…` : `${Agent} uses your answer exactly as you wrote it.`}</p>;
                          return (
                            <div id={`reading_${s.key}`} className="reading">
                              <p><strong>{Agent} will:</strong> {r.rule}{r.internal && <> <span className="chip">Internal · not told to customers</span></>}</p>
                              {r.note && <p className="reading-note"><strong>Not clear:</strong> {r.note} Add it to your answer and save.</p>}
                            </div>
                          );
                        })()}
                      </div>
                    </details>
                  );
                })}
              </div>
              <p className="hint">
                Skipped situations are fine: {agent} hands those chats to you. Rather talk it through?{" "}
                <Link href={`/b/${businessId}/interview`}>Answer them in a quick interview</Link>.
              </p>
            </section>

            <section className="card">
              <div className="card-head"><div><h2>Tone and extra rules</h2><p>{Agent} uses these as soon as they&apos;re saved.</p></div></div>
              <ToneEditor businessId={businessId} agent={Agent} tone={p.tone ?? ""} readOnly={readOnly} />
              {otherRules.length > 0 && (
                <div className="stack-sm">
                  <p className="eyebrow">Other rules from your documents</p>
                  <ul className="found-list small">
                    {otherRules.map((c) => (
                      <li key={c.id}>
                        <strong>{c.title}:</strong> {c.rule_summary}
                        {c.visibility === "internal" && <> <span className="chip">Internal</span></>}
                        {!readOnly && <RemoveRule businessId={businessId} cardId={c.id} />}
                        {c.evidence && <span className="evidence">{c.evidence}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {p.faqs.length > 0 && (
                <div className="stack-sm">
                  <p className="eyebrow">FAQs from your documents</p>
                  <FaqList businessId={businessId} faqs={p.faqs} readOnly={readOnly} />
                </div>
              )}
            </section>
            {aiOn && [...p.readings.values()].some((r) => r.pending) && <RefreshWhilePending />}
          </StepForm>
        </div>
      );
      break;
    }

    case "handoff": {
      const rules = await tenant(businessId, (trx) =>
        trx.selectFrom("escalation_rules").select(["key", "description", "enabled", "escalation_contact"]).where("status", "=", "approved").orderBy("created_at").execute(),
      );
      const contact = rules.find((r) => r.escalation_contact)?.escalation_contact ?? "";
      const on = rules.filter((r) => r.enabled).length;
      body = (
        <StepForm action={saveHandoff.bind(null, businessId)} {...formProps}>
          <section className="card">
            <div className="card-head">
              <div><h2>Who should be alerted?</h2></div>
              <span className="chip chip-warn">Required</span>
            </div>
            <Field
              id="contact"
              label="Phone number or email"
              required
              defaultValue={readOnly && contact ? contact.replace(/.(?=.{4})/g, "•") : contact}
              placeholder="+234 803 000 0000 or you@business.com"
              maxLength={120}
              hint={`They get a message whenever ${agent} steps back from a chat.`}
            />
          </section>
          <section className="card">
            <div className="card-head">
              <div><h2>Hand the chat to a person when…</h2><p>Turn off any you want {agent} to handle alone.</p></div>
              <span className="chip chip-info">{on} of {rules.length} on</span>
            </div>
            <fieldset className="bare">
              <legend className="sr-only">Hand the chat to a person when…</legend>
              <div className="toggle-list">
                {rules.map((r) => (
                  <label key={r.key} className="toggle-row">
                    <span>{r.description}</span>
                    <input type="checkbox" className="toggle" name={`enabled_${r.key}`} defaultChecked={r.enabled} />
                  </label>
                ))}
              </div>
            </fieldset>
          </section>
        </StepForm>
      );
      break;
    }

    case "review":
      body = <Review businessId={businessId} agent={Agent} progress={progress} readOnly={readOnly} backHref={formProps.backHref} completed={!!business.onboarding_completed_at} />;
      break;
  }

  return (
    <div className="setup">
      <Stepper steps={steps} agent={Agent === "Your agent" ? "your agent" : Agent} />
      <main className="setup-main">
        <div className="page-head">
          <p className="eyebrow brand">Step {index + 1} of {STEPS.length}</p>
          <h1>{meta.label}</h1>
          <p>{INTRO[step](Agent)}</p>
          {readOnly && <span className="chip view-only">View only</span>}
        </div>
        {body}
      </main>
    </div>
  );
}

function Review(props: { businessId: string; agent: string; progress: Progress; readOnly: boolean; backHref: string | null; completed: boolean }) {
  const { progress: p, businessId, agent } = props;
  const base = `/b/${businessId}/onboarding`;
  const done = doneCount(p);
  const left = requiredLeft(p);
  const items: { key: StepKey; label: string; ok: boolean; detail: string; required: boolean }[] = [
    { key: "basics", label: "Business basics", ok: p.done.basics, detail: p.done.basics ? "About, mission and agent name set" : "Add about, mission and agent name", required: isRequired("basics") },
    { key: "products", label: "Products & prices", ok: p.done.products, detail: `${p.counts.products} product${p.counts.products === 1 ? "" : "s"}${p.counts.systems ? ` · ${p.counts.systems} system${p.counts.systems === 1 ? "" : "s"} connected` : ""}`, required: isRequired("products") },
    { key: "delivery", label: "Delivery", ok: p.done.delivery, detail: `${p.counts.zones} area${p.counts.zones === 1 ? "" : "s"}`, required: isRequired("delivery") },
    {
      key: "protocols",
      label: "Protocols & documents",
      ok: p.done.protocols,
      detail: `${p.coverage.covered} of ${p.coverage.total} situations${p.coverage.partial ? `, ${p.coverage.partial} to confirm` : ""} · ${p.counts.documents} document${p.counts.documents === 1 ? "" : "s"}${p.coverage.reading ? ` (${p.coverage.reading} still being read)` : ""}`,
      required: isRequired("protocols"),
    },
    { key: "handoff", label: "Handoff", ok: p.done.handoff, detail: p.done.handoff ? "Alert contact set" : "Add who gets alerted", required: isRequired("handoff") },
  ];
  return (
    <StepForm action={finishOnboarding.bind(null, businessId)} readOnly={props.readOnly} canSubmit={p.canFinish} backHref={props.backHref} nextHref={`/b/${businessId}`} submitLabel={props.completed ? "Save" : "Finish setup"} accent>
      <section className="hero compact">
        <div className="ring lg" role="img" aria-label={`${done} of ${TOTAL_REQUIRED} steps done`} style={{ ["--pct" as string]: `${(done / TOTAL_REQUIRED) * 100}%` }}>
          <span>{done}/{TOTAL_REQUIRED}</span>
        </div>
        <div className="hero-body">
          <strong className="hero-title">{p.canFinish ? `${agent} is ready to sell.` : `${left} required step${left === 1 ? "" : "s"} to go.`}</strong>
          <span className="hero-muted">
            {p.canFinish
              ? done === TOTAL_REQUIRED ? "Every step is done. You can come back and change anything later." : !p.done.products ? `Every required step is done. Add products or connect a system so ${agent} can quote prices; until then it hands price questions to you.` : "Every required step is done. Answering more situations means fewer chats handed back to you."
              : "Complete the steps marked ! below to finish setup."}
          </span>
        </div>
      </section>
      <section className="card">
        <div className="card-head"><div><h2>Checklist</h2></div></div>
        <ul className="checklist">
          {items.map((i) => (
            <li key={i.key}>
              <span className={`tick ${i.ok ? "ok" : i.required ? "missing" : "optional"}`} aria-hidden>{i.ok ? "✓" : "!"}</span>
              <div>
                <strong>{i.label}{!i.ok && !i.required && <span className="chip chip-warn">Recommended</span>}{!i.ok && i.required && <span className="sr-only"> (required, not done)</span>}</strong>
                <span>{i.detail}</span>
              </div>
              <Link href={`${base}/${i.key}`}>{i.ok ? "Edit" : "Complete"}</Link>
            </li>
          ))}
        </ul>
        {props.completed && <p className="hint">Setup is complete. You can come back and edit any step at any time.</p>}
      </section>
      <section className="card inline">
        <div className="stack-sm" style={{ flex: "1 1 320px", gap: 4 }}>
          <strong>Try {agent} before you finish</strong>
          <span className="small muted">Chat as a customer would. Nothing is sent to real customers.</span>
        </div>
        <Link href={`/b/${businessId}#try`} className="button secondary small-button">Open test chat</Link>
      </section>
    </StepForm>
  );
}

function Field(props: { id: string; label: string; defaultValue?: string | null; placeholder?: string; required?: boolean; maxLength?: number; hint?: string; mono?: boolean }) {
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}{props.required && <span className="req" aria-hidden> *</span>}</label>
      <input id={props.id} name={props.id} style={props.mono ? { fontFamily: "var(--font-mono-stack)" } : undefined} defaultValue={props.defaultValue ?? ""} placeholder={props.placeholder} required={props.required} maxLength={props.maxLength} aria-describedby={props.hint ? `${props.id}-hint` : undefined} />
      {props.hint && <p id={`${props.id}-hint`} className="hint">{props.hint}</p>}
    </div>
  );
}

function Area(props: { id: string; label: string; defaultValue?: string | null; placeholder?: string; rows?: number; required?: boolean; maxLength?: number; hint?: string }) {
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}{props.required && <span className="req" aria-hidden> *</span>}</label>
      <textarea id={props.id} name={props.id} rows={props.rows ?? 3} defaultValue={props.defaultValue ?? ""} placeholder={props.placeholder} required={props.required} maxLength={props.maxLength} aria-describedby={props.hint ? `${props.id}-hint` : undefined} />
      {props.hint && <p id={`${props.id}-hint`} className="hint">{props.hint}</p>}
    </div>
  );
}
