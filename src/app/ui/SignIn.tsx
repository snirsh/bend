import { WebAuthnAbortService, WebAuthnError } from "@simplewebauthn/browser";
import { useEffect, useId, useRef, useState } from "react";
import { loginWithPasskey, registerPasskey, ServerError, type Auth } from "../server.ts";

const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;

const failure = (error: unknown, setup: boolean): string => {
  if (error instanceof ServerError) return setup && error.status === 403 ? "That setup token was not accepted." : sentence(error.message);
  if (error instanceof Error && error.name === "NotAllowedError") return "Passkey request was cancelled.";
  if (error instanceof WebAuthnError) return "This device could not use a passkey.";
  return "Could not reach the server.";
};

type Props = {
  readonly registered: boolean;
  /** Signed in, or signed out with the other screen when the server says so (409). */
  readonly onAuth: (auth: Auth) => void;
  /** Puts sign-in off for this page load; the menu offers it again. */
  readonly onContinue: () => void;
};

/** Sign-in with the stored passkey, or first-run setup of it. The setup token lives only in this component's state. */
export const SignIn = ({ registered, onAuth, onContinue }: Props) => {
  const id = useId();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Leaving this screen cancels the attempt at once: no passkey prompt opens after it, and no result comes back.
  const attempt = useRef<AbortController | null>(null);
  const cancel = () => {
    if (!attempt.current) return;
    attempt.current.abort();
    attempt.current = null;
    WebAuthnAbortService.cancelCeremony();
  };
  useEffect(() => cancel, []);

  const run = async (ceremony: (signal: AbortSignal) => Promise<unknown>) => {
    cancel();
    const controller = new AbortController();
    attempt.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError(null);
    try {
      await ceremony(signal);
      if (!signal.aborted) onAuth({ kind: "signed-in" });
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof ServerError && e.status === 409) onAuth({ kind: "signed-out", registered: !registered });
      else setError(failure(e, !registered));
    } finally {
      if (!signal.aborted) {
        attempt.current = null;
        setBusy(false);
      }
    }
  };

  const waiting = "Waiting for passkey…";
  return (
    <>
      <header className="appbar">
        <div>
          <p className="brand">bend</p>
          <div className="meta">{registered ? "signed out" : "first run"}</div>
        </div>
      </header>
      <main className="main">
        <div className="title">
          <h1>{registered ? "Sign in" : "Set up your passkey"}</h1>
          <div className="sub">{registered ? "Use your passkey to sync sessions with your trainer." : "Enter the setup token once to create this app’s passkey."}</div>
        </div>
        {registered ? (
          <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void run((signal) => loginWithPasskey(signal))}>
            {busy ? waiting : "Sign in with passkey"}
          </button>
        ) : (
          <form
            className="card"
            onSubmit={(e) => {
              e.preventDefault();
              const given = token.trim();
              setToken("");
              void run((signal) => registerPasskey(given, signal));
            }}
          >
            <label className="card-head" htmlFor={`${id}-token`}>
              Setup token
            </label>
            <input
              id={`${id}-token`}
              className="field"
              type="password"
              autoComplete="one-time-code"
              autoCapitalize="off"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.currentTarget.value)}
            />
            <button className="btn btn-primary" type="submit" disabled={busy || token.trim() === ""}>
              {busy ? waiting : "Set up passkey"}
            </button>
          </form>
        )}
        {error && (
          <p className="notice" data-tone="error" role="alert">
            {error}
          </p>
        )}
        <button
          className="btn btn-secondary"
          type="button"
          onClick={() => {
            cancel();
            onContinue();
          }}
        >
          Continue on this device
        </button>
      </main>
    </>
  );
};
