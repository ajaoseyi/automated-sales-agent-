"use client";
import { authClient } from "@/lib/auth-client";

export function SignOut() {
  return (
    <button type="button" className="secondary small-button" onClick={async () => { await authClient.signOut(); window.location.href = "/login"; }}>
      Sign out
    </button>
  );
}
