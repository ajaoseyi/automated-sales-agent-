"use client";
import Link from "next/link";
import { useState } from "react";
import { Logo } from "@/components/TopBar";
import { ArrowRight, Mail } from "@/components/icons";
import { authClient } from "@/lib/auth-client";
import { BRAND } from "@/lib/brand";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState("");

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    const { error } = await authClient.signIn.magicLink({ email, callbackURL: "/dashboard" });
    if (error) {
      setError(error.message ?? "Couldn't send the link. Try again.");
      setState("error");
    } else setState("sent");
  }

  return (
    <main className="split">
      <div className="split-hero">
        <Logo href="/login" onDark />
        <div className="stack">
          <h1>Your shop never closes.</h1>
          <p>{BRAND} answers your WhatsApp customers day and night: prices, delivery, discounts and orders, in your voice.</p>
        </div>
        <p className="foot hero-muted">Made for Nigerian businesses</p>
      </div>
      <div className="split-form">
        {state === "sent" ? (
          <div role="status">
            <div className="stack-sm">
              <h2>Check your email</h2>
              <p className="muted">We sent a sign-in link to <strong>{email}</strong>. It expires in 10 minutes.</p>
            </div>
            <div className="notice"><Mail /><span>Open the link on this device to sign in. Check spam if it doesn&apos;t arrive.</span></div>
            <button type="button" className="text" onClick={() => setState("idle")}>Use a different email</button>
          </div>
        ) : (
          <form onSubmit={onSubmit}>
            <div className="stack-sm">
              <h2>Sign in</h2>
              <p className="muted">No password needed. We&apos;ll email you a link that signs you straight in.</p>
            </div>
            <div className="field">
              <label htmlFor="email">Email address</label>
              <input id="email" type="email" required autoComplete="email" placeholder="you@yourbusiness.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <button type="submit" disabled={state === "sending"}>{state === "sending" ? "Sending…" : <>Email me a sign-in link<ArrowRight size={18} /></>}</button>
            {state === "error" && <p className="error" role="alert">{error}</p>}
            <div className="notice"><Mail /><span>Open the link on this device to sign in. Check spam if it doesn&apos;t arrive.</span></div>
            <p className="tiny muted">By continuing you agree to the <Link href="/privacy">privacy policy</Link>.</p>
          </form>
        )}
        {/* TODO(auth): phone / WhatsApp one-time-code login */}
      </div>
    </main>
  );
}
