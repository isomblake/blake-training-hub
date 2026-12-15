// Pure helpers for workout session selection and save tracking.
// Kept free of Supabase/React so the critical rules can be unit tested.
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
    .map(session => ({
      ...session,
      lastSetActivity: (session.sets || []).reduce(
        (latest, set) => Math.max(latest, set.created_at ? new Date(set.created_at).getTime() : 0), 0
      )
    }))
    .filter(session => {
      // Require actual recent set activity. A merely recent empty session is not enough
      // evidence that it is the workout the user intends to resume.
      return session.lastSetActivity >= cutoffTime && session.lastSetActivity < endTime;
    })
    .sort((a, b) =>
      b.lastSetActivity - a.lastSetActivity ||
      b.date.localeCompare(a.date) ||
      new Date(b.created_at) - new Date(a.created_at)
    );
}

function hasFailedSetSavesForSession(failedSaveKeys, sessionId) {
  const prefix = `${sessionId}|`;
  return Array.from(failedSaveKeys || []).some(key => key.startsWith(prefix));
}

async function settlePendingSetSaves(pendingSaves) {
  return Promise.allSettled(Array.from(pendingSaves || []));
}

module.exports = {
  getSetSaveKey,
  getResumableSessions,
  hasFailedSetSavesForSession,
  settlePendingSetSaves
};
