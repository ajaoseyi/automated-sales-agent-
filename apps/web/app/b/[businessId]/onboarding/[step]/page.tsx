import Link from "next/link";
import { notFound } from "next/navigation";
import { Stepper, type StepItem } from "@/components/Stepper";
import { StepForm } from "@/components/StepForm";
import { koboToNairaInput } from "@/lib/money";
import { getProgress, isStep, MIN_PROTOCOL_ANSWERS, nextStep, prevStep, STEPS, type Progress, type StepKey } from "@/lib/onboarding";
import { canEdit, requireMember, tenant } from "@/lib/session";
import { finishOnboarding, saveBasics, saveHandoff, saveProducts, saveProtocols, saveZones } from "../actions";
import { DocumentsPanel } from "../_steps/DocumentsPanel";
import { ProductsEditor } from "../_steps/ProductsEditor";
import { ProductPhotos } from "../_steps/ProductPhotos";
import { ZonesEditor } from "../_steps/ZonesEditor";
import { WhereWhenField } from "../_steps/WhereWhenField";
import { whereWhenToText, type Day } from "@/lib/where-when";

export const dynamic = "force-dynamic";

const INTRO: Record<StepKey, string> = {
  basics: "Tell your sales agent who you are. Customers will see this when they ask about the business.",
  products: "What you sell and for how much. The agent only quotes prices from this list.",
  delivery: "Where you deliver and what it costs, so the agent can give customers a full total.",
  protocols: "How you handle common situations. Write it the way you'd explain it to a new sales assistant, and upload any policies or chats you already have.",
  handoff: "When the agent should stop and hand the chat to a person, and who to alert.",
  review: "Check everything is in place before your agent goes live.",
};

export default async function OnboardingStep({ params }: { params: Promise<{ businessId: string; step: string }> }) {
  const { businessId, step } = await params;
  if (!isStep(step)) notFound();
  const { role } = await requireMember(businessId);
  const readOnly = !canEdit(role);
  const base = `/b/${businessId}/onboarding`;

  const { business, progress } = await tenant(businessId, async (trx) => ({
    business: await trx.selectFrom("businesses").selectAll().where("id", "=", businessId).executeTakeFirstOrThrow(),
    progress: await getProgress(trx, businessId),
  }));

  const steps: StepItem[] = STEPS.map((s) => ({
    ...s,
    href: `${base}/${s.key}`,
    status: s.key === step ? "current" : s.key !== "review" && progress.done[s.key] ? "done" : "todo",
  }));
  const meta = STEPS.find((s) => s.key === step)!;
  const back = prevStep(step);
  const formProps = { readOnly, backHref: back ? `${base}/${back}` : null, nextHref: `${base}/${nextStep(step)}` };

  let body: React.ReactNode;
  switch (step) {
    case "basics": {
      const id = (business.identity ?? {}) as Record<string, string | undefined>;
      const hours = (business.hours ?? {}) as Partial<Record<Day, string>>;
      body = (
        <StepForm action={saveBasics.bind(null, businessId)} {...formProps}>
          <section className="stack">
            <h3>Business</h3>
            <div className="grid-2">
              <Field id="name" label="Business name" required defaultValue={business.name} maxLength={120} />
              <Field id="category" label="Category" defaultValue={business.category} placeholder="e.g. Fashion & accessories" maxLength={80} />
            </div>
            <Area id="about" label="About the business" defaultValue={business.about} rows={4} maxLength={2000} hint="What you sell, who you sell to, and what makes you different." required />
            <div className="grid-2">
              <Area id="vision" label="Vision" defaultValue={business.vision} rows={3} maxLength={600} />
              <Area id="mission" label="Mission" defaultValue={business.mission} rows={3} maxLength={600} required />
            </div>
          </section>
          <section className="stack">
            <h3>Where and when</h3>
            <WhereWhenField
              businessId={businessId}
              readOnly={readOnly}
              initialText={business.where_when ?? whereWhenToText(business.locations, hours)}
              initial={{ locations: business.locations, hours }}
            />
          </section>
          <section className="stack">
            <h3>Your sales agent</h3>
            <div className="grid-2">
              <Field id="agent_name" label="Agent name" required defaultValue={id.agent_name} placeholder="e.g. Tolu" maxLength={40} hint="The name the agent introduces itself with." />
              <Field id="instagram" label="Instagram" defaultValue={id.instagram} placeholder="@yourshop" maxLength={60} />
            </div>
            <Area id="greeting" label="Greeting" defaultValue={id.greeting} rows={2} maxLength={300} placeholder="Hello! Welcome to … How can I help you today?" />
            <Field id="cac_number" label="CAC registration number" defaultValue={id.cac_number} placeholder="RC-…" maxLength={40} hint="Optional. Used when customers ask if you're legit." />
          </section>
        </StepForm>
      );
      break;
    }

    case "products": {
      const { rows, images } = await tenant(businessId, async (trx) => ({
        rows: await trx.selectFrom("products").select(["id", "name", "variant", "price_kobo", "in_stock", "description"]).orderBy("created_at").orderBy("name").execute(),
        images: await trx.selectFrom("product_images").select(["id", "product_id"]).orderBy("position").orderBy("created_at").execute(),
      }));
      body = (
        <>
          <StepForm action={saveProducts.bind(null, businessId)} {...formProps}>
            <ProductsEditor
              readOnly={readOnly}
              initial={rows.map((p) => ({ id: p.id, name: p.name, variant: p.variant ?? "", price: koboToNairaInput(p.price_kobo), in_stock: p.in_stock, description: p.description ?? "" }))}
            />
          </StepForm>
          <div className="card">
            <ProductPhotos
              businessId={businessId}
              readOnly={readOnly}
              products={rows.map((p) => ({ id: p.id, name: p.name, variant: p.variant, imageIds: images.filter((i) => i.product_id === p.id).map((i) => i.id) }))}
            />
          </div>
        </>
      );
      break;
    }

    case "delivery": {
      const rows = await tenant(businessId, (trx) => trx.selectFrom("delivery_zones").select(["zone", "fee_kobo", "eta"]).orderBy("fee_kobo").execute());
      body = (
        <StepForm action={saveZones.bind(null, businessId)} {...formProps}>
          <ZonesEditor readOnly={readOnly} initial={rows.map((z) => ({ zone: z.zone, fee: koboToNairaInput(z.fee_kobo), eta: z.eta ?? "" }))} />
        </StepForm>
      );
      break;
    }

    case "protocols": {
      const { situations, answers, docs } = await tenant(businessId, async (trx) => ({
        situations: await trx.selectFrom("situations").select(["key", "situation", "scenario_question", "is_supporting"]).orderBy("sort_order").execute(),
        answers: await trx
          .selectFrom("protocol_cards")
          .innerJoin("profile_versions", "profile_versions.id", "protocol_cards.profile_version_id")
          .where("profile_versions.status", "=", "draft")
          .where("protocol_cards.source", "=", "form")
          .select(["protocol_cards.situation_key", "protocol_cards.owner_words"])
          .execute(),
        docs: await trx.selectFrom("documents").select(["id", "original_name", "type", "size_bytes"]).orderBy("created_at", "desc").execute(),
      }));
      const byKey = new Map(answers.map((a) => [a.situation_key, a.owner_words]));
      const answered = situations.filter((s) => byKey.get(s.key)).length;
      body = (
        <div className="stack-lg">
          <section className="stack">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h3>Documents</h3>
              <span className="muted small">{docs.length} uploaded</span>
            </div>
            <DocumentsPanel
              businessId={businessId}
              readOnly={readOnly}
              maxMb={Number(process.env.MAX_UPLOAD_MB || 20)}
              docs={docs.map((d) => ({ id: d.id, name: d.original_name, type: d.type, size: d.size_bytes }))}
            />
          </section>
          <StepForm action={saveProtocols.bind(null, businessId)} {...formProps}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h3>How you handle situations</h3>
              <span className="muted small">{answered} of {situations.length} answered</span>
            </div>
            <p className="muted small">
              Answer at least {MIN_PROTOCOL_ANSWERS}, or upload a document above. Skip anything that doesn&apos;t apply — the agent hands those chats to you.
            </p>
            {situations.map((s) => (
              <details key={s.key} className="situation" open={!!byKey.get(s.key) || !s.is_supporting}>
                <summary>
                  <span>{s.situation}</span>
                  {byKey.get(s.key) ? <span className="badge badge-done">answered</span> : null}
                </summary>
                <label htmlFor={`answer_${s.key}`} className="question">{s.scenario_question}</label>
                <textarea id={`answer_${s.key}`} name={`answer_${s.key}`} rows={3} maxLength={2000} defaultValue={byKey.get(s.key) ?? ""} />
              </details>
            ))}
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
      body = (
        <StepForm action={saveHandoff.bind(null, businessId)} {...formProps}>
          <Field
            id="contact"
            label="Who should be alerted?"
            required
            defaultValue={readOnly && contact ? contact.replace(/.(?=.{4})/g, "•") : contact}
            placeholder="+234 803 000 0000 or you@business.com"
            maxLength={120}
            hint="Phone number or email that gets a message when the agent hands a chat over."
          />
          <fieldset className="bare">
            <legend className="label">Hand the chat to a person when…</legend>
            <ul className="plain rules">
              {rules.map((r) => (
                <li key={r.key}>
                  <label className="check">
                    <input type="checkbox" name={`enabled_${r.key}`} defaultChecked={r.enabled} />
                    <span>{r.description}</span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        </StepForm>
      );
      break;
    }

    case "review":
      body = <Review businessId={businessId} progress={progress} readOnly={readOnly} backHref={formProps.backHref} completed={!!business.onboarding_completed_at} />;
      break;
  }

  return (
    <main className="container onboarding">
      <p className="crumbs">
        <Link href={`/b/${businessId}`}>← {business.name}</Link>
        {readOnly && <span className="badge">view only</span>}
      </p>
      <Stepper steps={steps} />
      <div className="card">
        <h1>{meta.label}</h1>
        <p className="muted intro">{INTRO[step]}</p>
        {body}
      </div>
    </main>
  );
}

function Review(props: { businessId: string; progress: Progress; readOnly: boolean; backHref: string | null; completed: boolean }) {
  const { progress: p, businessId } = props;
  const base = `/b/${businessId}/onboarding`;
  const items: { key: StepKey; label: string; ok: boolean; detail: string; required: boolean }[] = [
    { key: "basics", label: "Business basics", ok: p.done.basics, detail: p.done.basics ? "About, mission and agent name set" : "Add about, mission and agent name", required: true },
    { key: "products", label: "Products & prices", ok: p.done.products, detail: `${p.counts.products} product${p.counts.products === 1 ? "" : "s"}`, required: true },
    { key: "delivery", label: "Delivery", ok: p.done.delivery, detail: `${p.counts.zones} area${p.counts.zones === 1 ? "" : "s"}`, required: true },
    {
      key: "protocols",
      label: "Protocols & documents",
      ok: p.done.protocols,
      detail: `${p.counts.answers} situation${p.counts.answers === 1 ? "" : "s"} answered, ${p.counts.documents} document${p.counts.documents === 1 ? "" : "s"}`,
      required: false,
    },
    { key: "handoff", label: "Handoff", ok: p.done.handoff, detail: p.done.handoff ? "Alert contact set" : "Add who gets alerted", required: true },
  ];
  return (
    <StepForm action={finishOnboarding.bind(null, businessId)} readOnly={props.readOnly} canSubmit={p.canFinish} backHref={props.backHref} nextHref={`/b/${businessId}`} submitLabel={props.completed ? "Save" : "Finish setup"}>
      <ul className="plain checklist">
        {items.map((i) => (
          <li key={i.key} className="row" style={{ justifyContent: "space-between" }}>
            <span className="row">
              <span className={`tick ${i.ok ? "ok" : i.required ? "missing" : "optional"}`} aria-hidden>{i.ok ? "✓" : i.required ? "!" : "–"}</span>
              <span>
                <strong>{i.label}</strong>
                {!i.required && <span className="muted small"> (recommended)</span>}
                <br />
                <span className="muted small">{i.detail}</span>
              </span>
            </span>
            <Link href={`${base}/${i.key}`} className="small">{i.ok ? "Edit" : "Complete"}</Link>
          </li>
        ))}
      </ul>
      {!p.canFinish && !props.readOnly && <p className="muted small">Complete the steps marked ! to finish setup.</p>}
      {props.completed && <p className="muted small">Setup is complete. You can come back and edit any step at any time.</p>}
    </StepForm>
  );
}

function Field(props: { id: string; label: string; defaultValue?: string | null; placeholder?: string; required?: boolean; maxLength?: number; hint?: string }) {
  return (
    <div>
      <label htmlFor={props.id}>{props.label}{props.required && <span className="req" aria-hidden> *</span>}</label>
      <input id={props.id} name={props.id} defaultValue={props.defaultValue ?? ""} placeholder={props.placeholder} required={props.required} maxLength={props.maxLength} aria-describedby={props.hint ? `${props.id}-hint` : undefined} />
      {props.hint && <p id={`${props.id}-hint`} className="hint">{props.hint}</p>}
    </div>
  );
}

function Area(props: { id: string; label: string; defaultValue?: string | null; placeholder?: string; rows?: number; required?: boolean; maxLength?: number; hint?: string }) {
  return (
    <div>
      <label htmlFor={props.id}>{props.label}{props.required && <span className="req" aria-hidden> *</span>}</label>
      <textarea id={props.id} name={props.id} rows={props.rows ?? 3} defaultValue={props.defaultValue ?? ""} placeholder={props.placeholder} required={props.required} maxLength={props.maxLength} aria-describedby={props.hint ? `${props.id}-hint` : undefined} />
      {props.hint && <p id={`${props.id}-hint`} className="hint">{props.hint}</p>}
    </div>
  );
}
