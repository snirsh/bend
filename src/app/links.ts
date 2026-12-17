import { isRecord } from "./reads.ts";

export type Link = { kind: "session"; seq: number } | { kind: "proposal" | "question"; id: string } | { kind: "trainer" | "next" | "history" | "week" };

export const readLink = (params: URLSearchParams): Link | null => {
  const seq = params.get("session");
  if (seq !== null) return Number.isSafeInteger(+seq) && +seq > 0 && String(+seq) === seq ? { kind: "session", seq: +seq } : { kind: "week" };
  for (const kind of ["proposal", "question"] as const) {
    const id = params.get(kind);
    if (id) return { kind, id };
  }
  if (params.get("trainer") === "1") return { kind: "trainer" };
  const tab = params.get("tab");
  if (tab === "progress" || tab === "history") return { kind: "history" };
  if (tab === "next") return { kind: "next" };
  return tab ? { kind: "week" } : null;
};

export const replaceLink = (query: string) => {
  const url = new URL(location.href);
  for (const key of ["session", "question", "proposal", "trainer", "tab"]) url.searchParams.delete(key);
  for (const [key, value] of new URLSearchParams(query)) url.searchParams.set(key, value);
  if (url.href !== location.href) history.replaceState(history.state, "", url);
};

// Ordinary questions and proposals without an open approval have no action in Bend.
export const trainerTarget = (body: unknown, link: Link) => {
  if (link.kind === "trainer") return { target: "notes" };
  if (!isRecord(body) || !(link.kind === "question" || link.kind === "proposal")) return;
  const proposal = link.kind === "proposal";
  const rows = proposal ? body.pendingProposals : body.openQuestions;
  if (!Array.isArray(rows)) return;
  const row: unknown = rows.find((r: unknown) => isRecord(r) && r.id === link.id);
  if (!isRecord(row)) return;
  if (!proposal && row.kind === "plan-approval") return { target: link.id };
  if (proposal && Array.isArray(body.openQuestions)) {
    const approval: unknown = body.openQuestions
      .slice()
      .reverse()
      .find((q: unknown) => isRecord(q) && q.kind === "plan-approval" && q.proposalId === link.id);
    if (isRecord(approval) && typeof approval.id === "string") return { target: approval.id };
  }
  const text = proposal ? row.reason : row.body;
  if (typeof text === "string" && text.trim()) return { target: "message", title: proposal ? "Plan proposal" : "Trainer question", text };
};
