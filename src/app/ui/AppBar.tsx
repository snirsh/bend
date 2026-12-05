import { Menu } from "./Menu.tsx";
import { usingFixture, type useSession } from "./useSession.ts";

/** What a screen can do: the session's actions, signing out while signed in, and signing in after it was put off. */
export type SessionApi = ReturnType<typeof useSession> & {
  readonly signOut: { readonly run: () => Promise<boolean>; readonly pending: boolean; readonly error: string | null } | null;
  readonly signIn: (() => void) | null;
};

type Props = { readonly meta: string; readonly session: SessionApi; readonly back?: (() => void) | undefined; readonly backLabel?: string };

/** `backLabel` names the screen the back control returns to. */
export const AppBar = ({ meta, session, back, backLabel = "This week" }: Props) => (
  <header className="appbar">
    <div className="appbar-start">
      {back && (
        <button className="icon-btn back-btn" type="button" aria-label={backLabel} onClick={back}>
          <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path d="M11 3.5 5.5 9l5.5 5.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
      <div>
        <p className="brand">bend</p>
        <div className="meta">{meta}</div>
      </div>
    </div>
    <div className="appbar-end">
      {usingFixture && <span className="chip">dev fixture</span>}
      <Menu session={session} />
    </div>
  </header>
);
