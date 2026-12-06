import { Menu } from "./Menu.tsx";
import { usingFixture, type useSession } from "./useSession.ts";

/** What a screen can do: the session's actions, signing out while signed in, and signing in after it was put off. */
export type SessionApi = Omit<ReturnType<typeof useSession>, "startNext"> & {
  /** Starts the next session, on a plan held for after the last workout when one is waiting. */
  readonly startNext: () => void;
  readonly signOut: { readonly run: () => Promise<boolean>; readonly pending: boolean; readonly error: string | null } | null;
  readonly signIn: (() => void) | null;
};

type Props = {
  readonly meta: string;
  readonly session: SessionApi;
  readonly back?: (() => void) | undefined;
  readonly backLabel?: string;
  /** The screen's h1, with the wordmark moved to the end side. Without it the wordmark sits above the meta. */
  readonly title?: string;
};

export const AppBar = ({ meta, session, back, backLabel = "This week", title }: Props) => {
  const brand = <p className="brand">bend</p>;
  return (
    <header className="appbar" data-title={title === undefined ? undefined : ""}>
      <div className="appbar-start">
        {back && (
          <button className="icon-btn back-btn" type="button" aria-label={backLabel} onClick={back}>
            <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="M11 3.5 5.5 9l5.5 5.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
        <div>
          {title === undefined ? brand : <h1>{title}</h1>}
          <div className="meta">{meta}</div>
        </div>
      </div>
      <div className="appbar-end">
        {title !== undefined && brand}
        {usingFixture && session.active === null && <span className="chip">dev fixture</span>}
        <Menu session={session} />
      </div>
    </header>
  );
};
