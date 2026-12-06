import { useEffect, useState } from "react";
import { land, shownFor, type Landed } from "../reads.ts";
import { fetchFeed, type Auth } from "../server.ts";
import { parseFeedNotes, type TrainerNote } from "../trainer-notes.ts";

const NONE: readonly TrainerNote[] = [];

/**
 * The trainer's latest notes, kept in memory only and shown only while signed in. They are read when the app turns signed
 * in while online, and again each time the device comes back online, so a read lost to a dropped connection is not the
 * last word. `land` decides which answer lands. Nothing waits on it.
 */
export const useTrainerNotes = (auth: Auth): readonly TrainerNote[] => {
  const [state, setState] = useState<Landed<readonly TrainerNote[]> | null>(null);
  useEffect(() => {
    if (auth.kind !== "signed-in") return;
    let live = true;
    let reads = 0;
    const read = () => {
      if (!navigator.onLine) return;
      const mine = ++reads;
      void fetchFeed().then((body) => live && setState((now) => land(now, auth, mine, body, parseFeedNotes)));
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
