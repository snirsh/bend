import { expect, test } from "bun:test";
import { readLink, trainerTarget } from "../../src/app/links.ts";
const parse = (query: string) => readLink(new URLSearchParams(query));

test("tab aliases and explicit targets", () => {
  for (const tab of ["today", "week", "unknown"]) expect(parse("tab=" + tab)).toEqual({ kind: "week" });
  for (const tab of ["history", "progress"]) expect(parse("tab=" + tab)).toEqual({ kind: "history" });
  expect(parse("tab=next")).toEqual({ kind: "next" });
  expect(parse("tab=week&session=42")).toEqual({ kind: "session", seq: 42 });
  expect(parse("trainer=1")).toEqual({ kind: "trainer" });
  expect(parse("from=coach")).toBeNull();
});
test("a session link requires an exact positive server sequence", () => {
  for (const seq of ["", "0", "01", "-2", "1.2", "1e2", "9007199254740992"]) expect(parse("session=" + seq)).toEqual({ kind: "week" });
});
test("a pending revision points to its own open approval", () => {
  const feed = {
    pendingProposals: [
      { id: "a", questionId: "first" },
      { id: "b", questionId: "second" },
    ],
    openQuestions: [{ id: "second", kind: "plan-approval", proposalId: "b" }],
  };
  for (const query of ["proposal=b", "question=second"]) expect(trainerTarget(feed, parse(query)!)).toEqual({ target: "second" });
  for (const query of ["proposal=second", "question=b"]) expect(trainerTarget(feed, parse(query)!)).toBeUndefined();
});

test("a new approval opens even when the proposal's previous verdict was accept", () => {
  const link = parse("proposal=p")!;
  const pendingProposals = [{ id: "p", questionId: "q2", verdict: "accept", reason: "Rest more" }];
  const openQuestions = [
    { id: "q2", kind: "plan-approval", proposalId: "p" },
    { id: "other", kind: "plan-approval", proposalId: "another" },
  ];
  expect(trainerTarget({ pendingProposals, openQuestions }, link)).toEqual({ target: "q2" });
  expect(trainerTarget({ pendingProposals, openQuestions: [] }, link)).toEqual({ target: "message", title: "Plan proposal", text: "Rest more" });
});
