// Pure helpers for workout session selection and save tracking.
// Kept free of Supabase/React so the critical rules can be unit tested.
function isSessionFinishing(finishingSessionId, sessionId) {
  return !!sessionId && finishingSessionId === sessionId;
}

function getSetSaveKey(sessionId, exerciseName, setNumber) {
  return `${sessionId}|${exerciseName}|${setNumber}`;
}

function getResumableSessions(candidates, date, days = 7) {
  // Compare timestamps against local calendar-day boundaries. Supabase timestamps
  // are UTC; slicing ISO dates would incorrectly push late-evening local workouts
  // into tomorrow and prevent the app from resuming them.
  const endExclusive = new Date(date + "T00:00:00");
  endExclusive.setDate(endExclusive.getDate() + 1);
  const cutoff = new Date(date + "T00:00:00");
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffTime = cutoff.getTime();
  const endTime = endExclusive.getTime();

  return (candidates || [])
    .filter(session => session && session.status === "in_progress" && session.date && session.date <= date)
    .map(session => {
      const lastSetActivity = (session.sets || []).reduce(
        (latest, set) => Math.max(latest, set.created_at ? new Date(set.created_at).getTime() : 0), 0
      );
      // A same-day session with no sets is still resumable. Otherwise a page reload
      // creates a duplicate because the new session has no set activity yet.
      const activity = lastSetActivity || (
        session.date === date && session.created_at ? new Date(session.created_at).getTime() : 0
      );
      return { ...session, lastSetActivity: activity };
    })
    .filter(session => session.lastSetActivity >= cutoffTime && session.lastSetActivity < endTime)
    .sort((a, b) =>
      b.lastSetActivity - a.lastSetActivity ||
      b.date.localeCompare(a.date) ||
      new Date(b.created_at) - new Date(a.created_at)
    );
}

function getStartupRecoverySelection(activeSessions, recentSessions, mesoShortName, date, routineKeys, weekCount) {
  const routineOrder = ["Upper A", "Lower A", "Upper B", "Lower B"];
  const matchingCompleted = (recentSessions || [])
    .filter(session => session.status === "completed" && session.notes &&
      session.notes.startsWith(mesoShortName + "-") &&
      routineOrder.some(routine => session.notes.includes(routine)))
    .sort((a, b) => {
      const dateOrder = String(b.date || "").localeCompare(String(a.date || ""));
      if (dateOrder) return dateOrder;
      const activity = session => Math.max(
        new Date(session.created_at || 0).getTime(),
        ...(session.sets || []).map(set => new Date(set.created_at || 0).getTime())
      );
      return activity(b) - activity(a);
    });
  const last = matchingCompleted[0] || null;

  let expected = null;
  if (last) {
    const routineMatch = last.notes.match(/(Upper [AB]|Lower [AB])/);
    const weekMatch = last.notes.match(/W(\\d+)D/);
    const lastRoutineIndex = routineMatch ? routineOrder.indexOf(routineMatch[1]) : -1;
    const lastWeek = weekMatch ? parseInt(weekMatch[1], 10) : NaN;
    if (lastRoutineIndex >= 0 && Number.isFinite(lastWeek)) {
      const nextRoutineIndex = (lastRoutineIndex + 1) % routineOrder.length;
      const nextWeek = lastWeek + (nextRoutineIndex === 0 ? 1 : 0);
      const routineIndex = routineKeys.indexOf(routineOrder[nextRoutineIndex]);
      const weekIndex = nextWeek - 1;
      if (routineIndex >= 0 && weekIndex >= 0 && weekIndex < weekCount) {
        expected = { routineIndex, weekIndex, routine: routineOrder[nextRoutineIndex], weekNumber: nextWeek };
      }
    }
  }

  const resumable = getResumableSessions(
    (activeSessions || []).filter(session => session.notes && session.notes.startsWith(mesoShortName + "-")),
    date
  );
  const matchingActive = expected
    ? resumable.find(session => {
        const routineMatch = session.notes.match(/(Upper [AB]|Lower [AB])/);
        const weekMatch = session.notes.match(/W(\\d+)D/);
        return routineMatch?.[1] === expected.routine &&
          weekMatch && parseInt(weekMatch[1], 10) === expected.weekNumber;
      })
    : resumable[0];

  if (matchingActive) {
    const routineMatch = matchingActive.notes.match(/(Upper [AB]|Lower [AB])/);
    const weekMatch = matchingActive.notes.match(/W(\\d+)D/);
    return {
      source: "active",
      routineIndex: expected?.routineIndex ?? routineKeys.indexOf(routineMatch?.[1]),
      weekIndex: expected?.weekIndex ?? Math.max(0, parseInt(weekMatch?.[1] || "1", 10) - 1),
      sessionId: matchingActive.id || null
    };
  }

  if (expected) {
    return { source: "history", routineIndex: expected.routineIndex, weekIndex: expected.weekIndex, sessionId: null };
  }
  return { source: "none", routineIndex: null, weekIndex: null, sessionId: null };
}
function hasFailedSetSavesForSession(failedSaveKeys, sessionId) {
  const prefix = `${sessionId}|`;
  return Array.from(failedSaveKeys || []).some(key => key.startsWith(prefix));
}

async function settlePendingSetSaves(pendingSaves) {
  return Promise.allSettled(Array.from(pendingSaves || []));
}

async function finishSessionAfterSetSaves({ pendingSaves, failedSaveKeys, sessionId, updateFeedback, finishSession }) {
  const saveResults = await settlePendingSetSaves(pendingSaves);
  if (
    saveResults.some(result => result.status === "rejected") ||
    hasFailedSetSavesForSession(failedSaveKeys, sessionId)
  ) {
    return { status: "set_save_failed" };
  }

  let feedbackResult;
  try {
    feedbackResult = await updateFeedback();
  } catch (error) {
    return { status: "feedback_save_failed", error };
  }
  if (!feedbackResult) return { status: "feedback_save_failed" };

  let finishResult;
  try {
    finishResult = await finishSession();
  } catch (error) {
    return { status: "finish_failed", error };
  }
  if (!finishResult) return { status: "finish_failed" };

  return { status: "completed", result: finishResult };
}

module.exports = {
  isSessionFinishing,
  getSetSaveKey,
  getResumableSessions,
  getStartupRecoverySelection,
  hasFailedSetSavesForSession,
  settlePendingSetSaves,
  finishSessionAfterSetSaves
};
