// Pure helpers for workout session selection and save tracking.
// Kept free of Supabase/React so the critical rules can be unit tested.
function getSetSaveKey(sessionId, exerciseName, setNumber) {
  return `${sessionId}|${exerciseName}|${setNumber}`;
}

function getResumableSessions(candidates, date, days = 7) {
  const today = new Date(date + "T12:00:00");
  const cutoff = new Date(today);
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffDate = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, "0")}-${String(cutoff.getDate()).padStart(2, "0")}`;

  return (candidates || [])
    .filter(session => session && session.status === "in_progress" && session.date && session.date <= date)
    .map(session => ({
      ...session,
      lastSetActivity: (session.sets || []).reduce(
        (latest, set) => Math.max(latest, set.created_at ? new Date(set.created_at).getTime() : 0), 0
      )
    }))
    .filter(session => {
      const activityDate = session.lastSetActivity
        ? new Date(session.lastSetActivity).toISOString().slice(0, 10)
        : null;
      // Require actual recent set activity. A merely recent empty session is not enough
      // evidence that it is the workout the user intends to resume.
      return !!activityDate && activityDate >= cutoffDate && activityDate <= date;
    })
    .sort((a, b) =>
      b.lastSetActivity - a.lastSetActivity ||
      b.date.localeCompare(a.date) ||
      new Date(b.created_at) - new Date(a.created_at)
    );
}

module.exports = { getSetSaveKey, getResumableSessions };
