const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildTrainingAnalysis,
  getMonday,
  normalizeMuscleGroup,
  parseActualRir,
  parseSessionMetadata,
} = require('../src/trainingAnalysis');

test('training analysis helpers', async (t) => {
  await t.test('uses Monday calendar week boundaries, including Sunday', () => {
    assert.equal(getMonday('2026-12-14').toISOString().slice(0, 10), '2026-12-14');
    assert.equal(getMonday('2026-12-13').toISOString().slice(0, 10), '2026-12-07');
  });

  await t.test('parses actual RIR tokens and rejects missing or invalid values', () => {
    assert.equal(parseActualRir('band:Green|rir:2'), 2);
    assert.equal(parseActualRir('rir:0'), 0);
    assert.equal(parseActualRir('band:Green'), null);
    assert.equal(parseActualRir('rir:11'), null);
  });

  await t.test('parses session metadata without modifying the source string', () => {
    assert.deepEqual(parseSessionMetadata('Meso 6-W3D4-Lower B'), {
      mesocycleNumber: 6, weekNumber: 3, dayNumber: 4, routine: 'Lower B',
    });
    assert.deepEqual(parseSessionMetadata('Meso 8-W2D3-Push Hypertrophy'), {
      mesocycleNumber: 8, weekNumber: 2, dayNumber: 3, routine: 'Push Hypertrophy',
    });
    assert.deepEqual(parseSessionMetadata('legacy workout'), {
      mesocycleNumber: null, weekNumber: null, dayNumber: null, routine: null,
    });
  });

  await t.test('normalizes muscle groups case-insensitively', () => {
    assert.equal(normalizeMuscleGroup('Quads'), 'quads');
    assert.equal(normalizeMuscleGroup('Side Delts'), 'side_delts');
    assert.equal(normalizeMuscleGroup(null), null);
  });
});

test('buildTrainingAnalysis', async (t) => {
  const exercises = [
    { id: 'barbell-bench', name: 'Barbell Bench Press', muscle_group: 'Chest', equipment: 'Barbell' },
    { id: 'cable-row', name: 'Cable Row', muscle_group: 'upper_back', equipment: 'Cable', cable_ratio: 2 },
  ];
  const sessions = [
    {
      id: 'w1-a', date: '2026-11-30', status: 'completed', notes: 'Meso 6-W2D1-Upper A', rir: '2', duration_minutes: 60,
      effort_rating: 'Moderate', feedback_notes: 'Normal session', skipped_exercises: ['Cable Row'],
      sets: [
        { id: 's1', exercise_id: 'barbell-bench', reps: 8, weight: 100, notes: 'rir:2' },
        { id: 's2', exercise_id: 'cable-row', reps: 12, weight: 50, notes: 'band:Green' },
      ],
    },
    {
      id: 'w2-a', date: '2026-12-07', status: 'completed', notes: 'Meso 6-W3D1-Upper A', rir: '2', duration_minutes: null,
      effort_rating: null, feedback_notes: null, skipped_exercises: [],
      sets: [{ id: 's3', exercise_id: 'barbell-bench', reps: 9, weight: 100, notes: 'rir:1' }],
    },
    {
      id: 'unfinished', date: '2026-12-08', status: 'in_progress', notes: 'Meso 6-W3D2-Lower A',
      sets: [{ id: 's4', exercise_id: 'barbell-bench', reps: 10, weight: 200, notes: 'rir:0' }],
    },
  ];

  await t.test('excludes in-progress sessions and reports coverage rather than filling missing values', () => {
    const result = buildTrainingAnalysis({ sessions, exercises, asOfDate: '2026-12-14' });
    assert.equal(result.sourceCoverage.completedSessions, 2);
    assert.equal(result.sourceCoverage.inProgressSessionsExcluded, 1);
    assert.equal(result.sourceCoverage.actualRirSets, 2);
    assert.equal(result.sourceCoverage.sessionsWithEffort, 1);
    assert.equal(result.sessionSummary.explicitSkippedExerciseCount, 1);
  });

  await t.test('uses most recent fully elapsed calendar week and compares prior four weeks', () => {
    const result = buildTrainingAnalysis({ sessions, exercises, asOfDate: '2026-12-14' });
    assert.equal(result.period.comparisonWeekStart, '2026-12-07');
    assert.equal(result.period.comparisonWeekEnd, '2026-12-13');
    assert.equal(result.weeklyComparison.latestCompletedWeek.completedSessionCount, 1);
    assert.equal(result.weeklyComparison.latestCompletedWeek.deloadStatus, 'unknown');
    assert.equal(result.weeklyComparison.priorFourWeeks.length, 4);
    assert.equal(result.weeklyComparison.sameMesocyclePriorWeeks.length, 1);
    assert.equal(result.weeklyComparison.sameMesocycleComparison.mesocycleNumber, 6);
  });

  await t.test('keeps the current week separate and partial', () => {
    const result = buildTrainingAnalysis({ sessions, exercises, asOfDate: '2026-12-14' });
    assert.equal(result.weeklyComparison.currentPartialWeek.start, '2026-12-14');
    assert.equal(result.weeklyComparison.currentPartialWeek.end, '2026-12-20');
    assert.equal(result.weeklyComparison.currentPartialWeek.complete, false);
    assert.equal(result.weeklyComparison.currentPartialWeek.completedSessionCount, 0);
  });

  await t.test('anchors Sunday reviews to the prior fully elapsed calendar week', () => {
    const result = buildTrainingAnalysis({ sessions, exercises, asOfDate: '2026-12-13' });
    assert.equal(result.period.comparisonWeekStart, '2026-11-30');
    assert.equal(result.period.comparisonWeekEnd, '2026-12-06');
    assert.equal(result.weeklyComparison.currentPartialWeek.start, '2026-12-07');
    assert.equal(result.weeklyComparison.currentPartialWeek.complete, false);
  });

  await t.test('retains a zero-session latest calendar week instead of skipping backward', () => {
    const result = buildTrainingAnalysis({
      sessions: [sessions[0]],
      exercises,
      asOfDate: '2026-12-14',
    });
    assert.equal(result.period.comparisonWeekStart, '2026-12-07');
    assert.equal(result.weeklyComparison.latestCompletedWeek.completedSessionCount, 0);
    assert.equal(result.weeklyComparison.priorFourWeeks[3].completedSessionCount, 1);
  });

  await t.test('uses primary muscle only and excludes cable e1RM estimates', () => {
    const result = buildTrainingAnalysis({ sessions, exercises, asOfDate: '2026-12-14' });
    assert.equal(result.muscleVolume.weekly.find((row) => row.muscleGroup === 'chest').latestWeekSets, 1);
    const bench = result.exercisePerformance.find((row) => row.exerciseId === 'barbell-bench');
    const cable = result.exercisePerformance.find((row) => row.exerciseId === 'cable-row');
    assert.ok(Math.abs(bench.bestEstimatedOneRepMax.value - 130) < 0.01);
    assert.equal(cable.bestEstimatedOneRepMax, null);
  });

  await t.test('excludes completed sessions dated after the analysis as-of date', () => {
    const futureSession = {
      id: 'future', date: '2026-12-15', status: 'completed', notes: 'Meso 6-W4D1-Upper A',
      sets: [{ id: 'future-set', exercise_id: 'barbell-bench', reps: 10, weight: 500, notes: 'rir:0' }],
    };
    const result = buildTrainingAnalysis({ sessions: [...sessions, futureSession], exercises, asOfDate: '2026-12-14' });
    assert.equal(result.sourceCoverage.completedSessions, 2);
    assert.equal(result.sourceCoverage.futureCompletedSessionsExcluded, 1);
    assert.equal(result.sessionSummary.totalLoggedSets, 3);
    assert.equal(result.period.end, '2026-12-07');
  });

  await t.test('preserves logged exercise set counts when performance fields are missing', () => {
    const incomplete = {
      id: 'incomplete', date: '2026-12-07', status: 'completed', notes: 'Meso 6-W3D2-Lower A',
      sets: [{ id: 'missing-load', exercise_id: 'barbell-bench', reps: 8, weight: null, notes: 'rir:2' }],
    };
    const result = buildTrainingAnalysis({ sessions: [incomplete], exercises, asOfDate: '2026-12-14' });
    const bench = result.exercisePerformance.find((row) => row.exerciseId === 'barbell-bench');
    assert.equal(bench.setCount, 1);
    assert.equal(bench.analyzableSetCount, 0);
    assert.equal(bench.setsMissingPerformanceData, 1);
    assert.equal(result.dataQuality.setsMissingPerformanceData, 1);
    assert.equal(result.dataQuality.setsAnalyzableForPerformance, 0);
    assert.equal(bench.bestRecordedLoad, null);
  });

  await t.test('rejects an invalid analysis date', () => {
    assert.throws(() => buildTrainingAnalysis({ sessions, exercises, asOfDate: 'not-a-date' }), /asOfDate/);
  });
});
