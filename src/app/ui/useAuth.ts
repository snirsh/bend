import { useCallback, useEffect, useRef, useState } from "react";
import { logout, probeAuth, type Auth } from "../server.ts";

/**
 * Starts "checking" and never holds up the app: the probe settles in the background, and any failure is local.
 * Signed out, the Sign in screen is offered only if the probe settled before the first tap, click or key press, so it never
 * replaces a screen in use. Otherwise, and after "Continue on this device", sign-in waits in the menu.
 * While local, the probe runs again when the device comes back online or the app back into view, so an app opened
 * offline at the gym still signs in and syncs later. A signed-out answer then waits in the menu too.
 */
export const useAuth = () => {
  const [auth, setAuth] = useState<Auth>({ kind: "checking" });
  const [deferred, setDeferred] = useState(false);

  useEffect(() => {
    let live = true;
    let touched = false;
    const touch = () => {
      touched = true;
    };
    // Click as well: assistive technology can activate a control with a click and no pointer or key event.
    const events = ["pointerdown", "keydown", "click"] as const;
    for (const event of events) window.addEventListener(event, touch, true);
    const settled = () => {
      for (const event of events) window.removeEventListener(event, touch, true);
    };
    void probeAuth(fetch).then((found) => {
      settled();
      if (!live) return;
      setDeferred(touched);
      setAuth(found);
    });
    return () => {
      live = false;
      settled();
    };
  }, []);

  // Read by the listeners below, which outlive the render they came from.
  const latest = useRef(auth);
  const queued = useRef<{ hiddenOk: boolean } | null>(null);
  const reprobeRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    latest.current = auth;
  });

  useEffect(() => {
    let probing = false;
    const reprobe = (hiddenOk = false) => {
      if (probing || latest.current.kind === "checking") {
        queued.current = { hiddenOk: (queued.current?.hiddenOk ?? false) || hiddenOk };
        return;
      }
      if (latest.current.kind !== "local") return;
      if (!hiddenOk && document.visibilityState !== "visible") return;
      probing = true;
      void probeAuth(fetch).then((found) => {
        probing = false;
        if (found.kind !== "local") {
          if (found.kind === "signed-out") setDeferred(true);
          setAuth((now) => (now.kind === "local" ? found : now));
          queued.current = null;
        } else if (queued.current) {
          const again = queued.current;
          queued.current = null;
          reprobe(again.hiddenOk);
        }
      });
    };
    reprobeRef.current = () => {
      const next = queued.current;
      queued.current = null;
      if (next) reprobe(next.hiddenOk);
    };
    const onOnline = () => reprobe(true);
    const onVisible = () => reprobe(false);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // A reconnect during the startup probe is tried once that probe settles to local.
  useEffect(() => {
    if (auth.kind === "checking") return;
    if (auth.kind !== "local") {
      queued.current = null;
      return;
    }
    if (queued.current) reprobeRef.current();
  }, [auth.kind]);

  // One logout at a time, whichever menu sent it: a late second logout would clear a sign-in made after the first.
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const outgoing = useRef(false);

  /** Resolves false when the server did not confirm, and the session stays signed in. */
  const signOut = useCallback(async (): Promise<boolean> => {
    if (outgoing.current) return false;
    outgoing.current = true;
    setSigningOut(true);
    setSignOutError(null);
    try {
      await logout();
    } catch {
      setSignOutError("Could not sign out. Check the connection and try again.");
      return false;
    } finally {
      outgoing.current = false;
      setSigningOut(false);
    }
    setSignOutError(null);
    setAuth({ kind: "signed-out", registered: true });
    return true;
  }, []);

  /**
   * The server answered a request with 401. The App shows Sign in only on This Week, so a workout on screen stays and Sign
   * in waits for the way home. With This Week already on screen, Sign in waits in the menu instead of replacing it.
   */
  const expire = useCallback((weekOnScreen: boolean) => {
    setDeferred(weekOnScreen);
    setAuth((now) => (now.kind === "signed-in" ? { kind: "signed-out", registered: true } : now));
  }, []);

  const defer = useCallback(() => setDeferred(true), []);
  const offerSignIn = useCallback(() => setDeferred(false), []);

  return {
    auth,
    setAuth,
    signOut,
    signingOut,
    signOutError,
    expire,
    signingIn: auth.kind === "signed-out" && !deferred,
    defer,
    offerSignIn: auth.kind === "signed-out" && deferred ? offerSignIn : null,
  };
};
