const ANALYSIS_SCHEMA_VERSION = '1.0.0';
const E1RM_EQUIPMENT = new Set(['barbell', 'smith', 'dumbbell', 'db', 'landmine']);

function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function dateParts(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { year, month, day, date };
}

function formatDateUTC(date) {
  return String(date.getUTCFullYear()) + '-' + String(date.getUTCMonth() + 1).padStart(2, '0') + '-' + String(date.getUTCDate()).padStart(2, '0');
}

function getMonday(value) {
  const parts = dateParts(value);
  if (!parts) return null;
  const date = new Date(parts.date);
  const day = date.getUTCDay();
  date.setUTCDate(date.getUTCDate() + (day === 0 ? -6 : 1 - day));
  return date;
}

function addDays(date, days) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function normalizeMuscleGroup(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return normalized || null;
}

function parseActualRir(notes) {
  if (typeof notes !== 'string') return null;
  const match = notes.match(/(?:^|\|)\s*rir\s*:\s*(\d+(?:\.\d+)?)(?=\s*(?:\||$))/i);
  if (!match) return null;
  const rir = Number(match[1]);
  return Number.isFinite(rir) && rir >= 0 && rir <= 10 ? rir : null;
}

function parseSessionMetadata(notes) {
  if (typeof notes !== 'string') return { mesocycleNumber: null, weekNumber: null, dayNumber: null, routine: null };
  const meso = notes.match(/\bMeso\s*(\d+)\b/i);
  const week = notes.match(/\bW(\d+)(?=\D|$)/i);
  const day = notes.match(/W\d+D(\d+)(?=\D|$)/i) || notes.match(/\bD(\d+)(?=\D|$)/i);
  const routineMatch = notes.match(/\bW\d+D\d+\s*-\s*(.+)$/i) || notes.match(/\bD\d+\s*-\s*(.+)$/i);
  const routine = routineMatch ? routineMatch[1].trim() || null : null;
  return {
    mesocycleNumber: meso ? Number(meso[1]) : null,
    weekNumber: week ? Number(week[1]) : null,
    dayNumber: day ? Number(day[1]) : null,
    routine,
  };
}

function normalizeEquipment(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : null;
}

function canEstimateOneRepMax(exercise, reps, weight) {
  const equipment = normalizeEquipment(exercise?.equipment);
  return E1RM_EQUIPMENT.has(equipment) && reps >= 3 && reps <= 10 && weight > 0;
}

function summarizeSession(session) {
  const sets = Array.isArray(session.sets) ? session.sets : [];
  const rirValues = sets.map((set) => parseActualRir(set.notes)).filter((value) => value !== null);
  const reps = sets.reduce((total, set) => total + Math.max(0, toNumber(set.reps) || 0), 0);
  const skipped = Array.isArray(session.skipped_exercises) ? session.skipped_exercises.filter((item) => typeof item === 'string' && item.trim()) : [];
  const metadata = parseSessionMetadata(session.notes);
  return {
    id: session.id,
    date: session.date,
    weekStart: formatDateUTC(getMonday(session.date)),
    mesocycleNumber: metadata.mesocycleNumber,
    mesocycleWeek: metadata.weekNumber,
    mesocycleDay: metadata.dayNumber,
    routine: metadata.routine,
    setCount: sets.length,
    repCount: reps,
    durationMinutes: toNumber(session.duration_minutes),
    plannedRir: session.rir ?? null,
    actualRirCount: rirValues.length,
    actualRirAverage: rirValues.length ? round(rirValues.reduce((sum, value) => sum + value, 0) / rirValues.length, 2) : null,
    effortRating: ['Easy', 'Moderate', 'Hard'].includes(session.effort_rating) ? session.effort_rating : null,
    feedbackNotes: typeof session.feedback_notes === 'string' && session.feedback_notes.trim() ? session.feedback_notes : null,
    skippedExercises: skipped,
  };
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function buildExercisePerformance(completedSessions, exerciseById) {
  const byExercise = new Map();
  completedSessions.forEach((session) => {
    (Array.isArray(session.sets) ? session.sets : []).forEach((set) => {
      const exercise = exerciseById.get(set.exercise_id);
      if (!exercise) return;
      const reps = toNumber(set.reps);
      const weight = toNumber(set.weight);
      if (!byExercise.has(exercise.id)) {
        byExercise.set(exercise.id, {
          exerciseId: exercise.id,
          exerciseName: exercise.name,
          equipment: exercise.equipment ?? null,
          muscleGroup: normalizeMuscleGroup(exercise.muscle_group),
          sessions: new Map(),
        });
      }
      const entry = byExercise.get(exercise.id);
      if (!entry.sessions.has(session.id)) entry.sessions.set(session.id, { sessionId: session.id, date: session.date, sets: [] });
      const validPerformanceData = reps !== null && reps > 0 && weight !== null && weight >= 0;
      const estimatedOneRepMax = validPerformanceData && canEstimateOneRepMax(exercise, reps, weight)
        ? round(weight * (1 + reps / 30), 2)
        : null;
      entry.sessions.get(session.id).sets.push({
        setId: set.id ?? null,
        reps: reps !== null && reps > 0 ? reps : null,
        recordedLoad: weight !== null && weight >= 0 ? weight : null,
        hasValidPerformanceData: validPerformanceData,
        actualRir: parseActualRir(set.notes),
        estimatedOneRepMax,
      });
    });
  });

  return Array.from(byExercise.values()).map((exercise) => {
    const sessions = Array.from(exercise.sessions.values()).sort((a, b) => a.date.localeCompare(b.date)).map((session) => {
      const estimatedSets = session.sets.filter((set) => set.estimatedOneRepMax !== null);
      const bestEstimated = estimatedSets.reduce((best, set) => !best || set.estimatedOneRepMax > best.estimatedOneRepMax ? set : best, null);
      const loadedSets = session.sets.filter((set) => set.recordedLoad !== null);
      const bestLoad = loadedSets.reduce((best, set) => !best || set.recordedLoad > best.recordedLoad ? set : best, null);
      const rirValues = session.sets.map((set) => set.actualRir).filter((value) => value !== null);
      return {
        sessionId: session.sessionId,
        date: session.date,
        setCount: session.sets.length,
        analyzableSetCount: session.sets.filter((set) => set.hasValidPerformanceData).length,
        setsMissingPerformanceData: session.sets.filter((set) => !set.hasValidPerformanceData).length,
        totalReps: session.sets.reduce((sum, set) => sum + (set.reps || 0), 0),
        bestRecordedLoad: bestLoad ? { load: bestLoad.recordedLoad, reps: bestLoad.reps } : null,
        bestEstimatedOneRepMax: bestEstimated ? { value: bestEstimated.estimatedOneRepMax, reps: bestEstimated.reps, load: bestEstimated.recordedLoad } : null,
        actualRirCount: rirValues.length,
        actualRirAverage: rirValues.length ? round(rirValues.reduce((sum, value) => sum + value, 0) / rirValues.length, 2) : null,
      };
    });
    const allSessionSets = Array.from(exercise.sessions.values()).flatMap((session) => session.sets.map((set) => ({ ...set, date: session.date })));
    const estimatedSets = allSessionSets.filter((set) => set.estimatedOneRepMax !== null);
    const bestEstimated = estimatedSets.reduce((best, set) => !best || set.estimatedOneRepMax > best.estimatedOneRepMax ? set : best, null);
    const loadedSets = allSessionSets.filter((set) => set.recordedLoad !== null);
    const bestLoad = loadedSets.reduce((best, set) => !best || set.recordedLoad > best.recordedLoad ? set : best, null);
    return {
      exerciseId: exercise.exerciseId,
      exerciseName: exercise.exerciseName,
      equipment: exercise.equipment,
      muscleGroup: exercise.muscleGroup,
      sessionCount: sessions.length,
      setCount: allSessionSets.length,
      analyzableSetCount: allSessionSets.filter((set) => set.hasValidPerformanceData).length,
      setsMissingPerformanceData: allSessionSets.filter((set) => !set.hasValidPerformanceData).length,
      bestRecordedLoad: bestLoad ? { load: bestLoad.recordedLoad, reps: bestLoad.reps, date: bestLoad.date } : null,
      bestEstimatedOneRepMax: bestEstimated ? { value: bestEstimated.estimatedOneRepMax, reps: bestEstimated.reps, load: bestEstimated.recordedLoad, date: bestEstimated.date } : null,
      estimatedOneRepMaxSetCount: estimatedSets.length,
      sessions,
    };
  }).sort((a, b) => a.exerciseName.localeCompare(b.exerciseName));
}

function buildTrainingAnalysis({ sessions = [], exercises = [], volumeLandmarks = [], asOfDate }) {
  const asOf = dateParts(asOfDate);
  if (!asOf) throw new Error('asOfDate must be a valid YYYY-MM-DD date string.');
  const exerciseById = new Map(exercises.map((exercise) => [exercise.id, exercise]));
  const completedWithValidDates = sessions.filter((session) => session.status === 'completed' && dateParts(session.date));
  const invalidCompletedDateCount = sessions.filter((session) => session.status === 'completed' && !dateParts(session.date)).length;
  const futureCompletedSessionCount = completedWithValidDates.filter((session) => session.date.slice(0, 10) > asOfDate).length;
  const completedSessions = completedWithValidDates.filter((session) => session.date.slice(0, 10) <= asOfDate);
  const inProgressCount = sessions.filter((session) => session.status === 'in_progress').length;
  const sortedCompleted = [...completedSessions].sort((a, b) => a.date.localeCompare(b.date));
  const sessionById = new Map(sortedCompleted.map((session) => [session.id, session]));
  const sessionSummaries = sortedCompleted.map(summarizeSession);
  const sets = sortedCompleted.flatMap((session) => Array.isArray(session.sets) ? session.sets : []);
  const actualRirCount = sets.filter((set) => parseActualRir(set.notes) !== null).length;
  const setsMissingPerformanceData = sets.filter((set) => {
    const reps = toNumber(set.reps);
    const weight = toNumber(set.weight);
    return reps === null || reps <= 0 || weight === null || weight < 0;
  }).length;
  const effortCount = sortedCompleted.filter((session) => ['Easy', 'Moderate', 'Hard'].includes(session.effort_rating)).length;
  const feedbackCount = sortedCompleted.filter((session) => typeof session.feedback_notes === 'string' && session.feedback_notes.trim()).length;
  const unknownExerciseSets = sets.filter((set) => !exerciseById.has(set.exercise_id)).length;
  const unknownMuscleSets = sets.filter((set) => {
    const exercise = exerciseById.get(set.exercise_id);
    return !exercise || !normalizeMuscleGroup(exercise.muscle_group);
  }).length;

  const asOfMonday = getMonday(asOfDate);
  // The current Monday-Sunday window is always partial until the following Monday.
  // Anchor the comparison to the immediately preceding calendar week, even when it has zero sessions.
  const anchorMonday = addDays(asOfMonday, -7);
  const comparisonWeeks = anchorMonday ? Array.from({ length: 5 }, (_, index) => {
    const monday = addDays(anchorMonday, (index - 4) * 7);
    const start = formatDateUTC(monday);
    const end = formatDateUTC(addDays(monday, 6));
    const weekSessions = sessionSummaries.filter((session) => session.weekStart === start);
    const weekSets = weekSessions.reduce((total, session) => total + session.setCount, 0);
    const weekRir = weekSessions.reduce((total, session) => total + session.actualRirCount, 0);
    const effortDistribution = { Easy: 0, Moderate: 0, Hard: 0 };
    const muscleVolume = {};
    const mesocycleNumbers = Array.from(new Set(weekSessions.map((session) => session.mesocycleNumber).filter((value) => value !== null))).sort((a, b) => a - b);
    const mesocycleWeekNumbers = Array.from(new Set(weekSessions.map((session) => session.mesocycleWeek).filter((value) => value !== null))).sort((a, b) => a - b);
    weekSessions.forEach((session) => {
      if (session.effortRating) effortDistribution[session.effortRating] += 1;
      const original = sessionById.get(session.id);
      (original?.sets || []).forEach((set) => {
        const exercise = exerciseById.get(set.exercise_id);
        const muscle = normalizeMuscleGroup(exercise?.muscle_group);
        if (muscle) muscleVolume[muscle] = (muscleVolume[muscle] || 0) + 1;
      });
    });
    return {
      start,
      end,
      complete: true,
      mesocycleNumbers,
      mesocycleWeekNumbers,
      mesocycleContext: mesocycleNumbers.length === 1 ? 'Meso ' + mesocycleNumbers[0] : mesocycleNumbers.length > 1 ? 'Mixed mesocycles' : 'Unclassified',
      deloadStatus: 'unknown',
      completedSessionCount: weekSessions.length,
      loggedSetCount: weekSets,
      loggedRepCount: weekSessions.reduce((total, session) => total + session.repCount, 0),
      durationMinutes: round(weekSessions.reduce((total, session) => total + (session.durationMinutes || 0), 0), 1),
      durationCoverage: weekSessions.filter((session) => session.durationMinutes !== null).length,
      actualRirSetCount: weekRir,
      rirCoverage: weekSets ? round(weekRir / weekSets, 3) : null,
      effortDistribution,
      skippedExerciseCount: weekSessions.reduce((total, session) => total + session.skippedExercises.length, 0),
      muscleVolume,
      sessions: weekSessions,
    };
  }) : [];
  const currentWeekStart = formatDateUTC(asOfMonday);
  const currentWeekEnd = formatDateUTC(addDays(asOfMonday, 6));
  const currentWeekSessions = sessionSummaries.filter((session) => session.weekStart === currentWeekStart);
  const currentWeekOriginalSessions = currentWeekSessions.map((session) => sessionById.get(session.id)).filter(Boolean);
  const currentWeekMuscleVolume = {};
  currentWeekOriginalSessions.forEach((session) => {
    (Array.isArray(session.sets) ? session.sets : []).forEach((set) => {
      const exercise = exerciseById.get(set.exercise_id);
      const muscle = normalizeMuscleGroup(exercise?.muscle_group);
      if (muscle) currentWeekMuscleVolume[muscle] = (currentWeekMuscleVolume[muscle] || 0) + 1;
    });
  });
  const currentPartialWeek = {
    start: currentWeekStart,
    end: currentWeekEnd,
    complete: false,
    completedSessionCount: currentWeekSessions.length,
    loggedSetCount: currentWeekSessions.reduce((total, session) => total + session.setCount, 0),
    loggedRepCount: currentWeekSessions.reduce((total, session) => total + session.repCount, 0),
    durationMinutes: round(currentWeekSessions.reduce((total, session) => total + (session.durationMinutes || 0), 0), 1),
    actualRirSetCount: currentWeekSessions.reduce((total, session) => total + session.actualRirCount, 0),
    effortDistribution: currentWeekSessions.reduce((distribution, session) => {
      if (session.effortRating) distribution[session.effortRating] += 1;
      return distribution;
    }, { Easy: 0, Moderate: 0, Hard: 0 }),
    skippedExerciseCount: currentWeekSessions.reduce((total, session) => total + session.skippedExercises.length, 0),
    muscleVolume: currentWeekMuscleVolume,
    sessions: currentWeekSessions,
  };
  const anchor = comparisonWeeks.length ? comparisonWeeks[4] : null;
  const previous = comparisonWeeks.slice(0, 4);
  const average = (key) => previous.length ? round(previous.reduce((sum, week) => sum + week[key], 0) / previous.length, 2) : null;
  const anchorMeso = anchor?.mesocycleNumbers?.length === 1 ? anchor.mesocycleNumbers[0] : null;
  const sameMesocyclePriorWeeks = anchorMeso === null ? [] : previous.filter((week) => week.mesocycleNumbers.length === 1 && week.mesocycleNumbers[0] === anchorMeso);
  const sameMesoAverage = (key) => sameMesocyclePriorWeeks.length ? round(sameMesocyclePriorWeeks.reduce((sum, week) => sum + week[key], 0) / sameMesocyclePriorWeeks.length, 2) : null;
  const muscleGroups = new Set(comparisonWeeks.flatMap((week) => Object.keys(week.muscleVolume)));
  const muscleVolumeComparison = Array.from(muscleGroups).sort().map((muscleGroup) => ({
    muscleGroup,
    latestWeekSets: anchor?.muscleVolume[muscleGroup] || 0,
    priorFourWeekAverage: previous.length ? round(previous.reduce((sum, week) => sum + (week.muscleVolume[muscleGroup] || 0), 0) / 4, 2) : null,
  }));

  const parsedMetadataCount = sessionSummaries.filter((session) => session.mesocycleNumber !== null).length;
  const effortDistribution = { Easy: 0, Moderate: 0, Hard: 0 };
  sessionSummaries.forEach((session) => { if (session.effortRating) effortDistribution[session.effortRating] += 1; });
  const landmarks = volumeLandmarks.map((landmark) => ({
    muscleGroup: normalizeMuscleGroup(landmark.muscle_group),
    mevSets: toNumber(landmark.mev_sets),
    mavSets: toNumber(landmark.mav_sets),
    mrvSets: toNumber(landmark.mrv_sets),
    mrvRecomp: toNumber(landmark.mrv_recomp),
    frequencyPerWeek: toNumber(landmark.freq_per_week),
  }));

  return {
    schemaVersion: ANALYSIS_SCHEMA_VERSION,
    generatedForDate: asOfDate,
    period: {
      start: sortedCompleted[0]?.date ?? null,
      end: sortedCompleted[sortedCompleted.length - 1]?.date ?? null,
      asOfDate,
      currentWeekStart: currentPartialWeek.start,
      currentWeekEnd: currentPartialWeek.end,
      comparisonWeekStart: anchor?.start ?? null,
      comparisonWeekEnd: anchor?.end ?? null,
      priorWeeks: previous.map((week) => ({ start: week.start, end: week.end })),
    },
    sourceCoverage: {
      completedSessions: sortedCompleted.length,
      inProgressSessionsExcluded: inProgressCount,
      futureCompletedSessionsExcluded: futureCompletedSessionCount,
      invalidCompletedSessionDatesExcluded: invalidCompletedDateCount,
      loggedSets: sets.length,
      exercisesInLibrary: exercises.length,
      exercisesUsed: new Set(sets.map((set) => set.exercise_id)).size,
      actualRirSets: actualRirCount,
      actualRirCoverage: sets.length ? round(actualRirCount / sets.length, 3) : null,
      sessionsWithEffort: effortCount,
      effortCoverage: sortedCompleted.length ? round(effortCount / sortedCompleted.length, 3) : null,
      sessionsWithFeedback: feedbackCount,
      feedbackCoverage: sortedCompleted.length ? round(feedbackCount / sortedCompleted.length, 3) : null,
      sessionsWithParsedMesocycle: parsedMetadataCount,
      parsedMesocycleCoverage: sortedCompleted.length ? round(parsedMetadataCount / sortedCompleted.length, 3) : null,
    },
    sessionSummary: {
      completedSessionCount: sortedCompleted.length,
      totalLoggedSets: sets.length,
      totalLoggedReps: sessionSummaries.reduce((total, session) => total + session.repCount, 0),
      totalDurationMinutes: round(sessionSummaries.reduce((total, session) => total + (session.durationMinutes || 0), 0), 1),
      effortDistribution,
      explicitSkippedExerciseCount: sessionSummaries.reduce((total, session) => total + session.skippedExercises.length, 0),
      sessions: sessionSummaries,
    },
    weeklyComparison: {
      latestCompletedWeek: anchor,
      currentPartialWeek,
      priorFourWeeks: previous,
      sameMesocyclePriorWeeks,
      sameMesocycleComparison: anchorMeso === null ? null : {
        mesocycleNumber: anchorMeso,
        comparableWeeksAvailable: sameMesocyclePriorWeeks.length,
        averages: sameMesocyclePriorWeeks.length ? {
          completedSessions: sameMesoAverage('completedSessionCount'),
          loggedSets: sameMesoAverage('loggedSetCount'),
          loggedReps: sameMesoAverage('loggedRepCount'),
        } : null,
        changeVsAverage: sameMesocyclePriorWeeks.length ? {
          completedSessions: round(anchor.completedSessionCount - sameMesoAverage('completedSessionCount'), 2),
          loggedSets: round(anchor.loggedSetCount - sameMesoAverage('loggedSetCount'), 2),
          loggedReps: round(anchor.loggedRepCount - sameMesoAverage('loggedRepCount'), 2),
        } : null,
      },
      averages: previous.length ? {
        completedSessions: average('completedSessionCount'),
        loggedSets: average('loggedSetCount'),
        loggedReps: average('loggedRepCount'),
      } : null,
      changeVsPriorFourWeekAverage: anchor && previous.length ? {
        completedSessions: round(anchor.completedSessionCount - average('completedSessionCount'), 2),
        loggedSets: round(anchor.loggedSetCount - average('loggedSetCount'), 2),
        loggedReps: round(anchor.loggedRepCount - average('loggedRepCount'), 2),
      } : null,
    },
    exercisePerformance: buildExercisePerformance(sortedCompleted, exerciseById),
    muscleVolume: {
      attribution: 'Primary exercise muscle_group only; raw logged set counts, no hard-set or secondary-muscle credit.',
      weekly: muscleVolumeComparison,
      landmarksReferenceOnly: landmarks,
    },
    dataQuality: {
      futureCompletedSessionsExcluded: futureCompletedSessionCount,
      invalidCompletedSessionDatesExcluded: invalidCompletedDateCount,
      setsWithUnknownExercise: unknownExerciseSets,
      setsWithUnknownPrimaryMuscle: unknownMuscleSets,
      setsWithoutActualRir: sets.length - actualRirCount,
      setsMissingPerformanceData,
      setsAnalyzableForPerformance: sets.length - setsMissingPerformanceData,
      sessionsWithoutEffort: sortedCompleted.length - effortCount,
      sessionsWithoutFeedback: sortedCompleted.length - feedbackCount,
      sessionsWithoutParsedMesocycle: sortedCompleted.length - parsedMetadataCount,
    },
    limitations: [
      'Logged sets are not necessarily equivalent to hard sets or effective volume.',
      'Only primary exercise muscle_group is attributed; secondary-muscle credits are not inferred.',
      'Missing set rows are not interpreted as skipped exercises or sets.',
      'Planned session RIR is kept separate from actual set-level RIR.',
      'Epley estimated 1RM is limited to 3–10 rep sets for explicitly identified barbell, Smith, dumbbell, DB, or landmine equipment; estimates are not comparable across exercise variations or equipment.',
      'Cable, bodyweight, banded, and unclassified equipment are excluded from estimated 1RM.',
      'Deload status is not inferred from lower volume; explicit program metadata is required.',
      'Historical Health data is not included in this workout-only calculation layer.',
    ],
  };
}

module.exports = {
  ANALYSIS_SCHEMA_VERSION,
  buildTrainingAnalysis,
  getMonday,
  normalizeMuscleGroup,
  parseActualRir,
  parseSessionMetadata,
};
