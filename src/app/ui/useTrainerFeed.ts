import { useEffect, useRef, useState } from "react";
import { land, shownFor, type Landed } from "../reads.ts";
import { fetchFeed, sendAnswer, type Auth } from "../server.ts";
import { parseFeedNotes, parsePlanApprovals, type PlanApproval, type TrainerNote } from "../trainer-notes.ts";
import { parseFeedActivePlan, type ActivePlan } from "../trainer-plan.ts";

export type Verdict = "accept" | "reject";

/** Where Snir's answer to a plan-approval question stands: none yet, on its way, refused or lost, or stored with its verdict. */
export type AnswerState = "open" | "sending" | "failed" | Verdict;

export type ShownApproval = { readonly approval: PlanApproval; readonly state: AnswerState };

/** `activePlan` is undefined until a read says, as parseFeedActivePlan reads it. */
type Feed = {
  readonly raw?: unknown;
  readonly notes: readonly TrainerNote[];
  readonly approvals: readonly PlanApproval[];
  readonly activePlan: ActivePlan | null | undefined;
};

/** This sign-in's answers, one per question: the latest attempt. */
type Answers = { readonly auth: Auth; readonly byQuestion: Readonly<Record<string, ShownApproval>> };

const NONE: Feed = { notes: [], approvals: [], activePlan: undefined };

const parseFeed = (body: unknown): Feed => ({ raw: body, notes: parseFeedNotes(body), approvals: parsePlanApprovals(body), activePlan: parseFeedActivePlan(body) });

const isVerdict = (state: AnswerState): state is Verdict => state === "accept" || state === "reject";

/**
 * The trainer's latest notes, open plan-approval questions and active plan, kept in memory only and shown only while signed in. They are
 * read when the app turns signed in while online, again each time the device comes back online, so a read lost to a dropped
 * connection is not the last word, and again after Snir answers. `land` decides which answer lands. Nothing waits on it.
 *
 * Answers live here, not in the card, so leaving This Week while one is on its way keeps it on its way: a second answer to
 * the same question waits until the first settles. A stored answer keeps its question on screen with its verdict for this
 * sign-in, though the next read no longer lists it. A reply that settles under another sign-in changes nothing, and a 401
 * under this one calls `onSignedOut`.
 */
export const useTrainerFeed = (auth: Auth, onSignedOut: () => void) => {
  const [settled, setSettled] = useState<Auth | null>(null);
  const [state, setState] = useState<Landed<Feed> | null>(null);
  const [answers, setAnswers] = useState<Answers | null>(null);
  const reread = useRef(() => {});
  // Read when a reply settles, after the render it was sent from.
  const latest = useRef({ auth, onSignedOut });
  latest.current = { auth, onSignedOut };
  // The sign-in each question's answer is on its way under. Checked before a render could disable the buttons.
  const pending = useRef(new Map<string, Auth>());
  useEffect(() => {
    if (auth.kind !== "signed-in") return;
    let live = true;
    let reads = 0;
    const read = () => {
      if (!navigator.onLine) return setSettled(auth);
      const mine = ++reads;
      void fetchFeed().then((body) => {
        if (live) {
          setState((now) => land(now, auth, mine, body, parseFeed));
          setSettled(auth);
        }
      });
    };
    // Each time the app is shown again too: a plan the trainer activated while it sat in the background reaches it.
    const shown = () => document.visibilityState === "visible" && read();
    reread.current = read;
    read();
    window.addEventListener("online", read);
    document.addEventListener("visibilitychange", shown);
    return () => {
      live = false;
      reread.current = () => {};
      window.removeEventListener("online", read);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [auth]);

  const answer = async (approval: PlanApproval, verdict: Verdict): Promise<void> => {
    const id = approval.questionId;
    if (pending.current.get(id) === auth) return;
    pending.current.set(id, auth);
    const record = (now: AnswerState) => setAnswers((was) => ({ auth, byQuestion: { ...(was?.auth === auth ? was.byQuestion : {}), [id]: { approval, state: now } } }));
    record("sending");
    const status = await sendAnswer(id, verdict).catch(() => 0);
    if (pending.current.get(id) === auth) pending.current.delete(id);
    if (latest.current.auth !== auth) return;
    if (status === 401) latest.current.onSignedOut();
    record(status === 200 ? verdict : "failed");
    if (status === 200) reread.current();
  };

  const feed = shownFor(state, auth) ?? NONE;
  const mine = answers?.auth === auth ? answers.byQuestion : {};
  const answered = Object.values(mine).filter((a) => isVerdict(a.state));
  const open = feed.approvals
    .filter((a) => !answered.some((d) => d.approval.questionId === a.questionId))
    .map((approval) => ({ approval, state: mine[approval.questionId]?.state ?? "open" }));
  // `feed` is a new object on every read, so its plan can be acted on per read, the same answer read again included.
  return { ready: auth.kind !== "signed-in" || settled === auth, feed, notes: feed.notes, approvals: [...answered, ...open], answer };
};
