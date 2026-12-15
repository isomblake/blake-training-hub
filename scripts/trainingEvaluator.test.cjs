const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildTrainingEvaluationRequest,
  validateTrainingEvaluation,
} = require('../src/trainingEvaluator');

function makeAnalysis() {
  return {
    schemaVersion: '1.0.0',
    generatedForDate: '2026-12-14',
    period: { start: '2026-01-17', end: '2026-12-13' },
    sourceCoverage: { completedSessions: 171, loggedSets: 3584, actualRirSets: 667 },
    dataQuality: { setsMissingPerformanceData: 0 },
    sessionSummary: {
      sessions: [
        { id: 's-old', date: '2026-10-01', setCount: 12, feedbackNotes: null },
        { id: 's-recent', date: '2026-12-10', setCount: 20, feedbackNotes: 'Felt strong' },
      ],
    },
    weeklyComparison: {
      latestCompletedWeek: { start: '2026-12-07', end: '2026-12-13', completedSessionCount: 4 },
      priorFourWeeks: [
        { start: '2026-11-09', end: '2026-11-15', completedSessionCount: 4 },
        { start: '2026-11-16', end: '2026-11-22', completedSessionCount: 1 },
        { start: '2026-11-23', end: '2026-11-29', completedSessionCount: 4 },
        { start: '2026-11-30', end: '2026-12-06', completedSessionCount: 4 },
      ],
      currentPartialWeek: { start: '2026-12-14', end: '2026-12-20', sessions: [] },
      averages: { loggedSets: 67 },
      changeVsPriorFourWeekAverage: { loggedSets: 14 },
      sameMesocycleComparison: null,
    },
    muscleVolume: { weekly: [{ muscleGroup: 'chest', latestWeekSets: 10, priorFourWeekAverage: 8 }] },
    exercisePerformance: [{
      exerciseId: 'ex-1',
      exerciseName: 'Smith Bench',
      equipment: 'Smith',
      muscleGroup: 'chest',
      sessions: [
        { sessionId: 's-recent', date: '2026-12-10', setCount: 3, analyzableSetCount: 3, totalReps: 24 },
      ],
    }],
    limitations: ['No health data in this analysis.'],
  };
}

function validOutput(request) {
  const weekRef = 'week:2026-12-07';
  const sessionRef = 'session:s-recent';
  const exerciseRef = 'exercise:ex-1';
  return {
    schemaVersion: '1.0.0',
    overallAssessment: { summary: 'Training volume was higher this week.', trend: 'mixed', confidence: 'moderate' },
    keyFindings: [{
      category: 'volume',
      title: 'Higher logged volume',
      observation: 'The latest week recorded more sets than the prior four-week average.',
      interpretation: 'This is a one-week difference, not yet a sustained trend.',
      evidenceRefs: [weekRef],
      confidence: 'moderate',
    }],
    hypotheses: [{
      statement: 'The increase may reflect normal progression.',
      supportingEvidenceRefs: [weekRef, exerciseRef],
      alternativeExplanations: ['Different session composition'],
      confidence: 'low',
    }],
    recommendations: [{
      action: 'Review whether the current workload remains manageable.',
      rationale: 'A higher logged set count is worth monitoring.',
      evidenceRefs: [weekRef, sessionRef],
      timeframe: 'Next one to two weeks',
      confidence: 'low',
      requiresUserApproval: true,
    }],
    watchNext: [{ metric: 'Weekly completed sessions', reason: 'Provides adherence context.', evidenceRefs: [weekRef] }],
    dataLimitations: ['Health and recovery data are unavailable.'],
    safetyNotes: [],
  };
}

test('buildTrainingEvaluationRequest', async (t) => {
  await t.test('creates compact evidence and retains sparse calendar weeks', () => {
    const request = buildTrainingEvaluationRequest(makeAnalysis());
    assert.equal(request.evaluatorVersion, '1.0.0');
    assert.equal(request.evidence.recentCompletedSessions.length, 1);
    assert.equal(request.evidence.recentCompletedSessions[0].id, 's-recent');
    assert.equal(request.evidence.priorFourCalendarWeeks[1].completedSessionCount, 1);
    assert.ok(request.evidence.evidenceRefCatalog.includes('week:2026-12-07'));
    assert.ok(request.evidence.evidenceRefCatalog.includes('session:s-recent'));
    assert.ok(request.evidence.evidenceRefCatalog.includes('exercise:ex-1'));
  });

  await t.test('keeps neutral missing-data and training-measurement rules in the instructions', () => {
    const request = buildTrainingEvaluationRequest(makeAnalysis());
    assert.match(request.systemInstructions, /Missing ratings or notes are unknown/);
    assert.match(request.systemInstructions, /not automatically hard sets/);
    assert.match(request.systemInstructions, /requiresUserApproval to true/);
    assert.match(request.systemInstructions, /Do not ask narrow or leading follow-up questions/);
  });

  await t.test('rejects unsupported or incomplete analysis inputs', () => {
    assert.throws(() => buildTrainingEvaluationRequest({}), /supported deterministic/);
  });
});

test('validateTrainingEvaluation', async (t) => {
  await t.test('accepts a complete structured evaluation with grounded evidence references', () => {
    const request = buildTrainingEvaluationRequest(makeAnalysis());
    const result = validateTrainingEvaluation(validOutput(request), request);
    assert.equal(result.valid, true);
    assert.deepEqual(result.errors, []);
  });

  await t.test('rejects invented evidence references', () => {
    const request = buildTrainingEvaluationRequest(makeAnalysis());
    const output = validOutput(request);
    output.keyFindings[0].evidenceRefs = ['week:2099-01-01'];
    const result = validateTrainingEvaluation(output, request);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((error) => error.includes('unsupported evidence reference')));
  });

  await t.test('rejects recommendations that bypass user approval', () => {
    const request = buildTrainingEvaluationRequest(makeAnalysis());
    const output = validOutput(request);
    output.recommendations[0].requiresUserApproval = false;
    const result = validateTrainingEvaluation(output, request);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((error) => error.includes('requiresUserApproval')));
  });

  await t.test('rejects invalid confidence, trend, and category labels', () => {
    const request = buildTrainingEvaluationRequest(makeAnalysis());
    const output = validOutput(request);
    output.overallAssessment.trend = 'certain';
    output.overallAssessment.confidence = 'absolute';
    output.keyFindings[0].category = 'medical_diagnosis';
    const result = validateTrainingEvaluation(output, request);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((error) => error.includes('trend is invalid')));
    assert.ok(result.errors.some((error) => error.includes('confidence is invalid')));
    assert.ok(result.errors.some((error) => error.includes('category is invalid')));
  });

  await t.test('rejects malformed sections and non-object model responses', () => {
    const request = buildTrainingEvaluationRequest(makeAnalysis());
    assert.equal(validateTrainingEvaluation('not-json', request).valid, false);
    const result = validateTrainingEvaluation({ schemaVersion: '1.0.0' }, request);
    assert.equal(result.valid, false);
    assert.ok(result.errors.length > 3);
  });
});
