import { useRef, useState } from "react";
import type { SessionApi } from "./AppBar.tsx";

type Props = { readonly session: SessionApi };

const download = (text: string, name: string) => {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/** Out-of-the-way actions: backup export/import, finishing early, notification opt-in, signing out. */
export const Menu = ({ session }: Props) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [permission, setPermission] = useState(() => (typeof Notification === "undefined" ? "unsupported" : Notification.permission));
  const { phase, signOut, signIn } = session;
  const logged = phase.kind === "active" ? phase.workout.logged.length : 0;

  const exportNow = () => {
    const text = session.exportFile();
    if (!text) return;
    download(text, `bend-backup-${new Date().toISOString().slice(0, 10)}.json`);
    setMessage({ ok: true, text: "Backup downloaded." });
  };

  const importNow = async (picked: File | undefined) => {
    if (!picked) return;
    const result = await session.importFile(await picked.text());
    setMessage({ ok: result.ok, text: result.message });
    if (file.current) file.current.value = "";
  };

  return (
    <>
      <button
        className="icon-btn"
        type="button"
        aria-label="Menu"
        aria-haspopup="dialog"
        onClick={() => {
          setMessage(null);
          setConfirming(false);
          dialog.current?.showModal();
        }}
      >
        <svg viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
          <circle cx="3.5" cy="9" r="1.5" />
          <circle cx="9" cy="9" r="1.5" />
          <circle cx="14.5" cy="9" r="1.5" />
        </svg>
      </button>
      <dialog className="menu" ref={dialog} aria-labelledby="menu-title" onClick={(e) => e.target === dialog.current && dialog.current.close()}>
        <h2 id="menu-title">Menu</h2>
        <p>Everything stays on this device. Import adds sessions to your history and never removes any.</p>
        <div className="menu-actions">
          <button className="tbtn" type="button" onClick={exportNow}>
            Export backup
          </button>
          <button className="tbtn" type="button" onClick={() => file.current?.click()}>
            Import backup
          </button>
          <input ref={file} type="file" accept="application/json,.json" hidden data-testid="import-file" onChange={(e) => void importNow(e.target.files?.[0])} />
          {permission === "default" && (
            <button className="tbtn" type="button" onClick={() => void Notification.requestPermission().then(setPermission)}>
              Notify me when rest ends
            </button>
          )}
          {signIn && phase.kind === "week" && (
            <button
              className="tbtn"
              type="button"
              onClick={() => {
                dialog.current?.close();
                signIn();
              }}
            >
              Sign in
            </button>
          )}
          {signOut && (
            <button
              className="tbtn"
              type="button"
              // One request at a time: a late second logout would clear a sign-in made after the first.
              disabled={signingOut}
              onClick={() => {
                setSigningOut(true);
                void signOut().then((ok) => {
                  setSigningOut(false);
                  if (!ok) setMessage({ ok: false, text: "Could not sign out. Check the connection and try again." });
                });
              }}
            >
              {signingOut ? "Signing out…" : "Sign out"}
            </button>
          )}
          <button className="tbtn" type="button" onClick={() => dialog.current?.close()}>
            Close
          </button>
          {phase.kind === "active" && (
            <button
              className="tbtn danger"
              type="button"
              disabled={logged === 0 || session.saving}
              onClick={() => (confirming ? void session.finish().then((ok) => ok && dialog.current?.close()) : setConfirming(true))}
            >
              {logged === 0 ? "Finish early (log a set first)" : confirming ? `Tap again to save ${logged} set${logged === 1 ? "" : "s"} and finish` : "Finish early"}
            </button>
          )}
        </div>
        {message && (
          <p className="notice" data-tone={message.ok ? "ok" : "error"} role={message.ok ? "status" : "alert"} style={{ marginTop: 12 }}>
            {message.text}
          </p>
        )}
      </dialog>
    </>
  );
};
