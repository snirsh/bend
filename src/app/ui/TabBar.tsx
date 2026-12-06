export type Tab = "today" | "next" | "history";

export const TABS: readonly { readonly tab: Tab; readonly label: string }[] = [
  { tab: "today", label: "Today" },
  { tab: "next", label: "Up next" },
  { tab: "history", label: "History" },
];

type Props = {
  /** The tab whose screen is showing. A preview of a session other than the next one has none. */
  readonly current: Tab | null;
  /** Up next is off when there is no session to open. */
  readonly upNext: boolean;
  readonly onSelect: (tab: Tab) => void;
};

/** The way between This Week, the next session's preview and Progress, fixed to the bottom of the app column. */
export const TabBar = ({ current, upNext, onSelect }: Props) => (
  <nav className="tabbar" aria-label="Main">
    {TABS.map(({ tab, label }) => (
      <button
        key={tab}
        className="tab"
        type="button"
        aria-current={tab === current ? "page" : undefined}
        disabled={tab === "next" && !upNext}
        onClick={() => tab !== current && onSelect(tab)}
      >
        {label}
      </button>
    ))}
  </nav>
);
