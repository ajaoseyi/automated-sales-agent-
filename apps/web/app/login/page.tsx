"use client";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";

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
    <main className="container" style={{ maxWidth: 420, paddingTop: 80 }}>
      <div className="card stack">
        <h1>Sign in</h1>
        {state === "sent" ? (
          <p>Check <strong>{email}</strong> for a sign-in link. It expires in 10 minutes.</p>
        ) : (
          <form onSubmit={onSubmit} className="stack">
            <div>
              <label htmlFor="email">Email</label>
              <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <button type="submit" disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Email me a sign-in link"}</button>
            {state === "error" && <p className="error">{error}</p>}
          </form>
        )}
        {/* TODO(auth): phone / WhatsApp one-time-code login */}
      </div>
    </main>
  );
}
