process.env.TZ = "America/Chicago";
const assert = require("node:assert/strict");
const { getNextHistorySetNumber, getWorkoutSessionKey, isSessionFinishing, getSetSaveKey, getResumableSessions, selectBestWorkoutSession, getStartupRecoverySelection, hasFailedSetSavesForSession, settlePendingSetSaves, finishSessionAfterSetSaves } = require("../src/workoutSessionIntegrity.js");

assert.equal(getNextHistorySetNumber([]), 1);
assert.equal(getNextHistorySetNumber([{ set_number: 1 }, { set_number: 3 }]), 4, "adding after a deleted middle set must not reuse an existing set number");
assert.equal(getNextHistorySetNumber([{ set_number: "2" }, { set_number: 5 }]), 6);

assert.equal(getWorkoutSessionKey("2026-12-17", "rp-meso-6", "Upper A", 4), "2026-12-17-rp-meso-6-UpperA-W4");
assert.notEqual(getWorkoutSessionKey("2026-12-17", "rp-meso-5", "Upper A", 4), getWorkoutSessionKey("2026-12-17", "rp-meso-6", "Upper A", 4));

assert.equal(isSessionFinishing("session-a", "session-a"), true);
assert.equal(isSessionFinishing("session-a", "session-b"), false);
assert.equal(isSessionFinishing(null, "session-a"), false);
assert.equal(getSetSaveKey("session-a", "Bench Press", 4), "session-a|Bench Press|4");
assert.notEqual(getSetSaveKey("session-a", "Bench Press", 4), getSetSaveKey("session-b", "Bench Press", 4));

const rows = [
  { id: "recent-old-date", status: "in_progress", date: "2026-12-10", created_at: "2026-12-10T10:00:00Z", sets: [{ created_at: "2026-12-16T04:30:00Z" }] },
  { id: "completed", status: "completed", date: "2026-12-15", sets: [{ created_at: "2026-12-15T13:00:00Z" }] },
  { id: "empty", status: "in_progress", date: "2026-12-15", sets: [] },
  { id: "stale", status: "in_progress", date: "2026-11-01", sets: [{ created_at: "2026-11-01T12:00:00Z" }] },
  { id: "future", status: "in_progress", date: "2026-12-16", sets: [{ created_at: "2026-12-16T12:00:00Z" }] },
  { id: "older-recent", status: "in_progress", date: "2026-12-12", created_at: "2026-12-12T10:00:00Z", sets: [{ created_at: "2026-12-14T12:00:00Z" }] }
];
const resumable = getResumableSessions(rows, "2026-12-15");
assert.deepEqual(resumable.map(x => x.id), ["recent-old-date", "older-recent"]);
assert.equal(resumable[0].lastSetActivity, Date.parse("2026-12-16T04:30:00Z"), "late-evening local activity remains on the local workout date");

const sessionCandidates = [
  { id: "today-empty", status: "in_progress", date: "2026-12-17", created_at: "2026-12-17T13:00:00Z", sets: [] },
  { id: "yesterday-active", status: "in_progress", date: "2026-12-16", created_at: "2026-12-16T13:00:00Z", sets: [{ created_at: "2026-12-17T15:00:00Z" }] }
];
assert.equal(
  selectBestWorkoutSession(sessionCandidates, "2026-12-17").id,
  "yesterday-active",
  "a same-day empty placeholder must not hide a recently active workout"
);
const newerTodaySession = {
  id: "today-active",
  status: "in_progress",
  date: "2026-12-17",
  created_at: "2026-12-17T16:00:00Z",
  sets: [{ created_at: "2026-12-17T17:00:00Z" }]
};
assert.equal(
  selectBestWorkoutSession([...sessionCandidates, newerTodaySession], "2026-12-17").id,
  "today-active",
  "the most recently active workout should win when multiple unfinished sessions exist"
);
assert.equal(
  selectBestWorkoutSession([sessionCandidates[0]], "2026-12-17").id,
  "today-empty",
  "a same-day empty session remains reusable when there is no active workout to resume"
);

const routineKeys = ["Upper A", "Lower A", "Upper B", "Lower B"];
const activeRecovery = getStartupRecoverySelection(
  [
    { id: "active-w4d1", status: "in_progress", date: "2026-12-10", notes: "Meso 6-W4D1-Upper A", sets: [{ created_at: "2026-12-16T04:30:00Z" }] },
    { id: "empty-active", status: "in_progress", date: "2026-12-15", notes: "Meso 6-W4D2-Lower A", sets: [] },
    { id: "future-active", status: "in_progress", date: "2026-12-16", notes: "Meso 6-W2D3-Upper B", sets: [{ created_at: "2026-12-16T12:00:00Z" }] }
  ],
  [{ id: "completed-w3", status: "completed", notes: "Meso 6-W3D4-Lower B" }],
  "Meso 6", "2026-12-15", routineKeys, 5
);
assert.deepEqual(activeRecovery, { source: "active", routineIndex: 0, weekIndex: 3, sessionId: "active-w4d1" });

const historyRecovery = getStartupRecoverySelection(
  [{ id: "empty", status: "in_progress", date: "2026-12-15", notes: "Meso 6-W4D1-Upper A", sets: [] }],
  [{ id: "last-completed", status: "completed", notes: "Meso 6-W3D4-Lower B" }],
  "Meso 6", "2026-12-15", routineKeys, 5
);
assert.deepEqual(historyRecovery, { source: "history", routineIndex: 0, weekIndex: 3, sessionId: "last-completed" });

const sameDayCompletionRecovery = getStartupRecoverySelection(
  [],
  [
    { id: "same-day-earlier", status: "completed", date: "2026-12-17", created_at: "2026-12-17T13:00:00Z", notes: "Meso 6-W2D1-Upper A", sets: [{ created_at: "2026-12-17T14:00:00Z" }] },
    { id: "same-day-later", status: "completed", date: "2026-12-17", created_at: "2026-12-17T15:00:00Z", notes: "Meso 6-W3D2-Lower A", sets: [{ created_at: "2026-12-17T16:00:00Z" }] }
  ],
  "Meso 6", "2026-12-18", routineKeys, 5
);
assert.deepEqual(
  sameDayCompletionRecovery,
  { source: "history", routineIndex: 2, weekIndex: 2, sessionId: "same-day-later" },
  "when multiple sessions share a date, recovery should advance from the most recently active one"
);

const noRecovery = getStartupRecoverySelection([], [], "Meso 6", "2026-12-15", routineKeys, 5);
assert.equal(noRecovery.source, "none");

assert.equal(hasFailedSetSavesForSession(["session-a|Bench Press|4"], "session-a"), true);
assert.equal(hasFailedSetSavesForSession(["session-b|Bench Press|4"], "session-a"), false);

(async () => {
  let releaseSave;
  const pending = new Set([new Promise(resolve => { releaseSave = resolve; })]);
  const settledPromise = settlePendingSetSaves(pending);
  releaseSave("saved");
  const settled = await settledPromise;
  assert.equal(settled.length, 1);
  assert.equal(settled[0].status, "fulfilled");

  const failed = await settlePendingSetSaves([Promise.reject(new Error("save failed"))]);
  assert.equal(failed[0].status, "rejected");

  // Session completion waits for an in-flight save before updating feedback or finishing.
  let releaseInFlight;
  const inFlight = new Promise(resolve => { releaseInFlight = resolve; });
  const callOrder = [];
  const completionPromise = finishSessionAfterSetSaves({
    pendingSaves: new Set([inFlight]),
    failedSaveKeys: [],
    sessionId: "session-ok",
    updateFeedback: async () => { callOrder.push("feedback"); return { id: "session-ok" }; },
    finishSession: async () => { callOrder.push("finish"); return { id: "session-ok", status: "completed" }; }
  });
  await Promise.resolve();
  assert.deepEqual(callOrder, [], "completion must wait while a set save is pending");
  releaseInFlight({ id: "saved-set" });
  const completion = await completionPromise;
  assert.equal(completion.status, "completed");
  assert.deepEqual(callOrder, ["feedback", "finish"]);

  // A swallowed set-save error is still blocked by the session-scoped failure ledger.
  const blockedCalls = [];
  const blocked = await finishSessionAfterSetSaves({
    pendingSaves: [],
    failedSaveKeys: ["session-bad|Tricep Extension|4"],
    sessionId: "session-bad",
    updateFeedback: async () => { blockedCalls.push("feedback"); return true; },
    finishSession: async () => { blockedCalls.push("finish"); return true; }
  });
  assert.equal(blocked.status, "set_save_failed");
  assert.deepEqual(blockedCalls, [], "failed set saves must block both feedback update and completion");

  // Feedback persistence must succeed before the session can be marked complete.
  const feedbackFailure = await finishSessionAfterSetSaves({
    pendingSaves: [],
    failedSaveKeys: [],
    sessionId: "session-feedback-fail",
    updateFeedback: async () => null,
    finishSession: async () => { throw new Error("must not finish"); }
  });
  assert.equal(feedbackFailure.status, "feedback_save_failed");

  // A failed completion update must be reported rather than treated as success.
  const finishFailure = await finishSessionAfterSetSaves({
    pendingSaves: [],
    failedSaveKeys: [],
    sessionId: "session-finish-fail",
    updateFeedback: async () => ({ id: "session-finish-fail" }),
    finishSession: async () => null
  });
  assert.equal(finishFailure.status, "finish_failed");

  const thrownFinishFailure = await finishSessionAfterSetSaves({
    pendingSaves: [], failedSaveKeys: [], sessionId: "session-finish-throws",
    updateFeedback: async () => ({ id: "session-finish-throws" }),
    finishSession: async () => { throw new Error("network failure"); }
  });
  assert.equal(thrownFinishFailure.status, "finish_failed");
  console.log("Workout session integrity tests passed.");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
