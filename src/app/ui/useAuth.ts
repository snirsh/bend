import { useCallback, useEffect, useRef, useState } from "react";
import { logout, probeAuth, type Auth } from "../server.ts";

/**
 * Starts "checking" and never holds up the app: the probe settles in the background, and any failure is local.
 * Signed out, the Sign in screen is offered only if the probe settled before the first tap, click or key press, so it never
 * replaces a screen in use. Otherwise, and after "Continue on this device", sign-in waits in the menu.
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
    setDeferred(false);
    setAuth({ kind: "signed-out", registered: true });
    return true;
  }, []);

  const defer = useCallback(() => setDeferred(true), []);
  const offerSignIn = useCallback(() => setDeferred(false), []);

  return {
    auth,
    setAuth,
    signOut,
    signingOut,
    signOutError,
    signingIn: auth.kind === "signed-out" && !deferred,
    defer,
    offerSignIn: auth.kind === "signed-out" && deferred ? offerSignIn : null,
  };
};
