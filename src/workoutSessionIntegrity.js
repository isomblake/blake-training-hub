// Pure helpers for workout session selection and save tracking.
// Kept free of Supabase/React so the critical rules can be unit tested.
function getNextHistorySetNumber(existingSets) {
  return (existingSets || []).reduce(
    (max, set) => Math.max(max, Number(set?.set_number) || 0),
    0
  ) + 1;
}

function getWorkoutSessionKey(date, mesoId, routineKey, weekNumber) {
  return date + "-" + mesoId + "-" + routineKey.replace(/\s+/g, "") + "-W" + weekNumber;
}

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

function selectBestWorkoutSession(candidates, date) {
  const rows = candidates || [];
  const todaySessions = rows.filter(session =>
    session && session.status === "in_progress" && session.date === date
  );
  const resumableSessions = getResumableSessions(rows, date);

  // Keep both today's empty placeholder and any recently active older session.
  // A same-day empty placeholder must not hide a real workout with saved sets.
  const unique = new Map();
  [...todaySessions, ...resumableSessions].forEach(session => {
    if (session && session.id) unique.set(session.id, session);
  });

  const activityTime = session => (session.sets || []).reduce(
    (latest, set) => Math.max(latest, set.created_at ? new Date(set.created_at).getTime() : 0),
    0
  );
  return [...unique.values()].sort((a, b) => {
    const activityDifference = activityTime(b) - activityTime(a);
    if (activityDifference !== 0) return activityDifference;
    const countDifference = (b.sets || []).length - (a.sets || []).length;
    if (countDifference !== 0) return countDifference;
    return new Date(b.created_at || 0) - new Date(a.created_at || 0);
  })[0] || null;
}

function getStartupRecoverySelection(activeSessions, recentSessions, mesoShortName, date, routineKeys, weekCount) {
  const routineOrder = ["Upper A", "Lower A", "Upper B", "Lower B"];
  const active = getResumableSessions(
    (activeSessions || []).filter(session => session.notes && session.notes.includes(mesoShortName)),
    date
  )[0];

  if (active) {
    const routineMatch = active.notes.match(/(Upper [AB]|Lower [AB])/);
    const weekMatch = active.notes.match(/W(\d+)D/);
    const routineIndex = routineMatch ? routineKeys.indexOf(routineMatch[1]) : -1;
    const parsedWeek = weekMatch ? parseInt(weekMatch[1], 10) - 1 : -1;
    return {
      source: "active",
      routineIndex: routineIndex >= 0 ? routineIndex : null,
      weekIndex: parsedWeek >= 0 && parsedWeek < weekCount ? parsedWeek : null,
      sessionId: active.id
    };
  }

  const completed = (recentSessions || [])
    .filter(session =>
      session.status === "completed" && session.notes &&
      routineOrder.some(routine => session.notes.includes(routine)) &&
      session.notes.includes(mesoShortName)
    )
    .sort((a, b) => {
      const lastActivity = session => (session.sets || []).reduce(
        (latest, set) => Math.max(latest, set.created_at ? new Date(set.created_at).getTime() : 0),
        0
      );
      return lastActivity(b) - lastActivity(a) ||
        String(b.date || "").localeCompare(String(a.date || "")) ||
        new Date(b.created_at || 0) - new Date(a.created_at || 0);
    });
  const last = completed[0];
  if (!last) return { source: "none", routineIndex: null, weekIndex: null, sessionId: null };

  const routineMatch = last.notes.match(/(Upper [AB]|Lower [AB])/);
  const weekMatch = last.notes.match(/W(\d+)D/);
  if (!routineMatch) return { source: "none", routineIndex: null, weekIndex: null, sessionId: null };
  const lastIndex = routineOrder.indexOf(routineMatch[1]);
  if (lastIndex < 0) return { source: "none", routineIndex: null, weekIndex: null, sessionId: null };

  const nextRoutine = routineOrder[(lastIndex + 1) % routineOrder.length];
  const routineIndex = routineKeys.indexOf(nextRoutine);
  let weekIndex = null;
  if (weekMatch) {
    const lastWeek = parseInt(weekMatch[1], 10);
    const targetWeek = lastIndex === routineOrder.length - 1 ? lastWeek + 1 : lastWeek;
    const candidateWeek = targetWeek - 1;
    if (candidateWeek >= 0 && candidateWeek < weekCount) weekIndex = candidateWeek;
  }
  return {
    source: "history",
    routineIndex: routineIndex >= 0 ? routineIndex : null,
    weekIndex,
    sessionId: last.id || null
  };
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
  getNextHistorySetNumber,
  getWorkoutSessionKey,
  isSessionFinishing,
  getSetSaveKey,
  getResumableSessions,
  selectBestWorkoutSession,
  getStartupRecoverySelection,
  hasFailedSetSavesForSession,
  settlePendingSetSaves,
  finishSessionAfterSetSaves
};
