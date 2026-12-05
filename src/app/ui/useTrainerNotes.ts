import { useEffect, useState } from "react";
import { fetchFeed, type Auth } from "../server.ts";
import { parseFeedNotes, type TrainerNote } from "../trainer-notes.ts";

const NONE: readonly TrainerNote[] = [];

/**
 * The trainer's latest notes, kept in memory only and shown only while signed in. They are read when the app turns signed
 * in while online, and again each time the device comes back online, so a read lost to a dropped connection is not the
 * last word. Only the newest read's answer lands, and a read that fails keeps the notes already on screen. Nothing waits
 * on it.
 */
export const useTrainerNotes = (auth: Auth): readonly TrainerNote[] => {
  const [notes, setNotes] = useState(NONE);
  const signedIn = auth.kind === "signed-in";
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    let newest = 0;
    const read = () => {
      if (!navigator.onLine) return;
      const mine = ++newest;
      void fetchFeed().then((body) => {
        if (live && mine === newest && body !== null) setNotes(parseFeedNotes(body));
      });
    };
    read();
    window.addEventListener("online", read);
    return () => {
      live = false;
      window.removeEventListener("online", read);
    };
  }, [signedIn]);
  return signedIn ? notes : NONE;
};
