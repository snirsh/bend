import { useEffect, useState } from "react";
import { fetchFeed, type Auth } from "../server.ts";
import { parseFeedNotes, type TrainerNote } from "../trainer-notes.ts";

const NONE: readonly TrainerNote[] = [];

/**
 * The trainer's latest notes, read once each time the app turns signed in while online and kept in memory only. They show
 * only while signed in. A feed that fails or is not there yet is no notes, and nothing waits on it.
 */
export const useTrainerNotes = (auth: Auth): readonly TrainerNote[] => {
  const [notes, setNotes] = useState(NONE);
  const signedIn = auth.kind === "signed-in";
  useEffect(() => {
    if (!signedIn || !navigator.onLine) return;
    let live = true;
    void fetchFeed().then((body) => live && setNotes(parseFeedNotes(body)));
    return () => {
      live = false;
    };
  }, [signedIn]);
  return signedIn ? notes : NONE;
};
