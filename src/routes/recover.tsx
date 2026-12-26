import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { requestPasswordReset, confirmPasswordReset } from "@/server/auth.functions";

export const Route = createFileRoute("/recover")({ component: Recovery });

function Recovery() {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [done, setDone] = useState(false);
  useEffect(() => { setToken(location.hash.slice(1)); }, []);
  return <main className="mx-auto max-w-md space-y-5 px-6 py-20">
    <a href="/app" className="text-sm underline">Back to Zhuoton</a>
    <h1 className="text-2xl">{token ? "Choose a new password" : "Reset your password"}</h1>
    {!done && <form className="space-y-4" onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      const value = String(new FormData(event.currentTarget).get("value"));
      setBusy(true);
      try {
        if (token) {
          await confirmPasswordReset({ data: { token, newPassword: value } });
          history.replaceState(null, "", "/recover");
          setMessage("Password updated. Sign in again on each device.");
        } else {
          await requestPasswordReset({ data: { email: value } });
          setMessage("If you have a password account, check your inbox and spam folder. Only the newest link works, for 15 minutes. For Google accounts, use Sign in with Google.");
        }
        setDone(true);
      } catch {
        setMessage(token ? "Could not reset your password. Try a stronger password or request a fresh link." : "Recovery is unavailable. Check your address and try again later.");
      } finally { setBusy(false); }
    }}>
      <label className="block">{token ? "New password" : "Account email"}
        <input className="mt-2 w-full rounded-lg border bg-surface p-3" name="value" required type={token ? "password" : "email"} autoComplete={token ? "new-password" : "email"} />
      </label>
      <button disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-primary-foreground">{busy ? "Please wait…" : token ? "Update password" : "Email reset link"}</button>
    </form>}
    <p role="status">{message}</p>
    {token && !done && <a className="underline" href="/recover">Request another link</a>}
  </main>;
}
