import { useEffect, useRef, useState } from "react";
import { land, shownFor, type Landed } from "../reads.ts";
import { fetchFeed, sendAnswer, type Auth } from "../server.ts";
import { parseFeedNotes, parsePlanApprovals, type PlanApproval, type TrainerNote } from "../trainer-notes.ts";

export type Verdict = "accept" | "reject";

/** A plan-approval question on This Week: open until Snir's answer lands, then answered with his verdict. */
export type ShownApproval = { readonly approval: PlanApproval; readonly verdict: Verdict | null };

type Feed = { readonly notes: readonly TrainerNote[]; readonly approvals: readonly PlanApproval[] };

const NONE: Feed = { notes: [], approvals: [] };

const parseFeed = (body: unknown): Feed => ({ notes: parseFeedNotes(body), approvals: parsePlanApprovals(body) });

/**
 * The trainer's latest notes and open plan-approval questions, kept in memory only and shown only while signed in. They are
 * read when the app turns signed in while online, again each time the device comes back online, so a read lost to a dropped
 * connection is not the last word, and again after Snir answers. `land` decides which answer lands. Nothing waits on it.
 *
 * `answer` resolves true once the server stored the answer. The question then stays on screen with its verdict for this
 * sign-in, though the next read no longer lists it. A 401 calls `onSignedOut`.
 */
export const useTrainerFeed = (auth: Auth, onSignedOut: () => void) => {
  const [state, setState] = useState<Landed<Feed> | null>(null);
  const [answered, setAnswered] = useState<{ readonly auth: Auth; readonly list: readonly ShownApproval[] } | null>(null);
  const reread = useRef(() => {});
  useEffect(() => {
    if (auth.kind !== "signed-in") return;
    let live = true;
    let reads = 0;
    const read = () => {
      if (!navigator.onLine) return;
      const mine = ++reads;
      void fetchFeed().then((body) => live && setState((now) => land(now, auth, mine, body, parseFeed)));
    };
    reread.current = read;
    read();
    window.addEventListener("online", read);
    return () => {
      live = false;
      reread.current = () => {};
      window.removeEventListener("online", read);
    };
  }, [auth]);

  const answer = async (approval: PlanApproval, verdict: Verdict): Promise<boolean> => {
    const status = await sendAnswer(approval.questionId, verdict).catch(() => 0);
    if (status === 401) onSignedOut();
    if (status !== 200) return false;
    setAnswered((now) => ({ auth, list: [...(now?.auth === auth ? now.list : []), { approval, verdict }] }));
    reread.current();
    return true;
  };

  const feed = shownFor(state, auth) ?? NONE;
  const done = answered?.auth === auth ? answered.list : [];
  const open = feed.approvals.filter((a) => !done.some((d) => d.approval.questionId === a.questionId)).map((approval) => ({ approval, verdict: null }));
  return { notes: feed.notes, approvals: [...done, ...open], answer };
};
