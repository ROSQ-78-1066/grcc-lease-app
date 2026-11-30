"use client";
import { useEffect, useState } from "react";
import { anniversaryFor, emptyForm, firstEscalationFor, LeaseForm, recalc, Suite, terminationFor } from "@/lib/lease";
import { StepFinish } from "./StepFinish";
import { StepReview } from "./StepReview";
import { StepSuite } from "./StepSuite";
import { StepTenant } from "./StepTenant";

export type Touched = Partial<Record<"terminationDate" | "anniversaryDate" | "firstEscalationDate" | "renewalStartDate" | "securityDeposit", boolean>>;

export interface WizardState {
  form: LeaseForm;
  suite: Suite | null;
  touched: Touched;
  aiNotes: string[];
  landlordEmail: string;
  /** Set when revising an existing draft (Dashboard → Revise draft). */
  revise?: { key: string; fromVersion: number; newVersion: boolean };
}

const addDay = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** Mark as "touched" any date/deposit the broker had set by hand, so the review step doesn't recalculate it. */
function touchedFrom(f: LeaseForm): Touched {
  const c = f.commencementDate;
  return {
    terminationDate: !!c && f.terminationDate !== terminationFor(c, f.termMonths),
    anniversaryDate: !!c && f.anniversaryDate !== anniversaryFor(c),
    firstEscalationDate: !!c && f.firstEscalationDate !== firstEscalationFor(c),
    renewalStartDate: !!f.terminationDate && !!f.renewalStartDate && f.renewalStartDate !== addDay(f.terminationDate),
    securityDeposit: f.securityDeposit !== f.totalInitialMonthlyPayment,
  };
}

const STEPS = ["Suite & Template", "Tenant Documents", "Review & Customize", "Generate & Send"];

export function Wizard({ reviseKey }: { reviseKey?: string }) {
  const [step, setStep] = useState(0);
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(!!reviseKey);
  const [st, setSt] = useState<WizardState>({
    form: recalc(emptyForm()),
    suite: null,
    touched: {},
    aiNotes: [],
    landlordEmail: "",
  });
  const update = (p: Partial<WizardState>) => setSt((s) => ({ ...s, ...p }));

  useEffect(() => {
    if (!reviseKey) return;
    fetch(`/api/drafts?key=${encodeURIComponent(reviseKey)}`)
      .then((r) => r.json())
      .then((j) => {
        if (j.error) throw new Error(j.error);
        if (j.deal.status === "executed") throw new Error("This lease has already been executed and can't be revised.");
        if (j.deal.signing?.lease?.status === "out") throw new Error("This lease is out for signature. Cancel the signing on the Dashboard before revising it.");
        const form: LeaseForm = { ...emptyForm(), ...j.deal.form };
        setSt((s) => ({ ...s, form, touched: touchedFrom(form), revise: { key: j.deal.key, fromVersion: j.deal.version, newVersion: true } }));
        setStep(2);
      })
      .catch((e) => setLoadErr((e as Error).message))
      .finally(() => setLoading(false));
  }, [reviseKey]);

  if (loading) return <p className="text-sm text-stone-500">Loading the draft…</p>;
  if (loadErr)
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        {loadErr} <a className="underline" href="/">Back to the dashboard</a>
      </div>
    );

  return (
    <div>
      {st.revise && (
        <div className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <b>Revising {st.revise.key}</b> (currently version {st.revise.fromVersion}).{" "}
          {st.revise.newVersion
            ? `Generating saves this as Draft v${st.revise.fromVersion + 1}; version ${st.revise.fromVersion} is kept unchanged.`
            : `Saved as Draft v${st.revise.fromVersion + 1}. Generating again updates v${st.revise.fromVersion + 1}.`}
        </div>
      )}
      <div className="mb-5 sm:hidden">
        <div className="text-xs font-semibold uppercase tracking-wide text-stone-500">
          Step {step + 1} of {STEPS.length}
        </div>
        <div className="text-lg font-semibold">{STEPS[step]}</div>
        <div className="mt-2 grid grid-cols-4 gap-1.5">
          {STEPS.map((label, i) => (
            <button
              key={label}
              type="button"
              disabled={i > step}
              onClick={() => setStep(i)}
              aria-label={`Step ${i + 1}: ${label}`}
              className={`h-1.5 rounded-full ${i <= step ? "bg-brand-600" : "bg-stone-200"}`}
            />
          ))}
        </div>
      </div>
      <ol className="mb-8 hidden grid-cols-4 gap-2 sm:grid">
        {STEPS.map((label, i) => (
          <li key={label}>
            <button
              type="button"
              disabled={i > step}
              onClick={() => setStep(i)}
              className={`w-full rounded-lg border px-3 py-2.5 text-left transition ${
                i === step
                  ? "border-brand-600 bg-brand-50"
                  : i < step
                    ? "border-stone-200 bg-white hover:border-brand-600"
                    : "border-stone-200 bg-stone-100 text-stone-400"
              }`}
            >
              <span className="block text-xs font-semibold uppercase tracking-wide text-stone-500">Step {i + 1}</span>
              <span className="block text-sm font-medium">{label}</span>
            </button>
          </li>
        ))}
      </ol>

      {step === 0 && <StepSuite st={st} update={update} next={() => setStep(1)} />}
      {step === 1 && <StepTenant st={st} update={update} back={() => setStep(0)} next={() => setStep(2)} />}
      {step === 2 && <StepReview st={st} update={update} back={() => setStep(1)} next={() => setStep(3)} />}
      {step === 3 && <StepFinish st={st} update={update} back={() => setStep(2)} />}
    </div>
  );
}
