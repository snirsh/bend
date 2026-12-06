import { useEffect, useState } from "react";
import { land, shownFor, type Landed } from "../reads.ts";
import { fetchFeed, type Auth } from "../server.ts";
import { parseFeedNotes, type TrainerNote } from "../trainer-notes.ts";
import { parseFeedActivePlan, type ActivePlan } from "../trainer-plan.ts";

/** What the app reads in GET /api/trainer/feed. `activePlan` is undefined until a read says, as parseFeedActivePlan reads it. */
export type TrainerFeed = { readonly notes: readonly TrainerNote[]; readonly activePlan: ActivePlan | null | undefined };

const NONE: TrainerFeed = { notes: [], activePlan: undefined };

const parseFeed = (body: unknown): TrainerFeed => ({ notes: parseFeedNotes(body), activePlan: parseFeedActivePlan(body) });

/**
 * The trainer's latest feed, kept in memory only and shown only while signed in. It is read when the app turns signed
 * in while online, and again each time the device comes back online, so a read lost to a dropped connection is not the
 * last word. `land` decides which answer lands. Nothing waits on it.
 */
export const useTrainerFeed = (auth: Auth): TrainerFeed => {
  const [state, setState] = useState<Landed<TrainerFeed> | null>(null);
  useEffect(() => {
    if (auth.kind !== "signed-in") return;
    let live = true;
    let reads = 0;
    const read = () => {
      if (!navigator.onLine) return;
      const mine = ++reads;
      void fetchFeed().then((body) => live && setState((now) => land(now, auth, mine, body, parseFeed)));
    };
    read();
    window.addEventListener("online", read);
    return () => {
      live = false;
      window.removeEventListener("online", read);
    };
  }, [auth]);
  return shownFor(state, auth) ?? NONE;
};
