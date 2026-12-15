process.env.TZ = "America/Chicago";
const assert = require("node:assert/strict");
const { getSetSaveKey, getResumableSessions, getStartupRecoverySelection, hasFailedSetSavesForSession, settlePendingSetSaves } = require("../src/workoutSessionIntegrity.cjs");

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

const noRecovery = getStartupRecoverySelection([], [], "Meso 6", "2026-12-15", routineKeys, 5);
assert.equal(noRecovery.source, "none");
\nassert.equal(hasFailedSetSavesForSession(["session-a|Bench Press|4"], "session-a"), true);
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
  console.log("Workout session integrity tests passed.");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
