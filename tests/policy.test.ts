import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ROLLBACK_AT,
  REVIEW_AT,
  THRESHOLD_DISCLOSURE,
  describeSignature,
  detectSignature,
  extractCodeNamed,
  scoreEvidence,
  validateApproval,
  nextEliminationState
} from '../src/policy.ts';
import type { Incident } from '../src/policy.ts';
import {
  localTrafficAgent,
  localDeployAgent,
  localCodeAgent,
  localCoordinator,
  localReviewerAgent
} from '../src/local-agents.ts';
import type { Breakdown } from '../src/agents.ts';
import { BASELINE_DEPLOYS, DECOYS, SCENARIOS } from '../src/scenarios.ts';
import type { Deploy } from '../src/scenarios.ts';

const NOW = 1_760_000_000_000;

function makeDeploy(version: string, minutesAgo: number, author: string, summary: string, diff: string): Deploy {
  return { version, ts: NOW - minutesAgo * 60_000, author, summary, diff };
}

function makeIncident(overrides: Partial<Incident> = {}): Incident {
  return {
    id: 1,
    opened_ts: NOW,
    status: 'awaiting_approval',
    headline: '/checkout · Toronto — 502 Bad Gateway',
    signature: { city: 'Toronto', route: '/checkout' },
    error: '502 Bad Gateway',
    messages: [],
    pending: [],
    reproduced: true,
    suspect_version: 'v43',
    tier: 'rollback',
    candidates: ['v42', 'v43'],
    ...overrides
  };
}

describe('Evidence scoring & hand-weighted threshold boundaries', () => {
  const suspect = makeDeploy('v43', 1, 'priya', 'Payments routing', 'pay-gw-pool-c');

  it('exposes explicit disclosure that the 85-point threshold is not calibrated accuracy', () => {
    assert.equal(ROLLBACK_AT, 0.85);
    assert.equal(REVIEW_AT, 0.5);
    assert.match(THRESHOLD_DISCLOSURE, /hand-weighted/i);
    assert.match(THRESHOLD_DISCLOSURE, /not calibrated/i);
  });

  it('scores full strong evidence at 100/100 (rollback tier)', () => {
    const res = scoreEvidence({
      reproduced: true,
      signature: { city: 'Toronto', route: '/checkout' },
      reporters: 10,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 2,
      rival: 0
    });
    assert.equal(res.confidence, 1);
    assert.equal(res.percent, 100);
    assert.equal(res.tier, 'rollback');
  });

  it('enforces exact 84 vs 85 rollback boundary', () => {
    // 10 (probe) + 10 (isolated) + 10 (reporters>=8) + 15 (recent) + 20 (codeOnly) + 15 (own=yes) + 0 = 80
    // With reporters=8 and rival>0 but own>rival (8 pts) => 10+10+10+15+20+15+8 = 88 -> rollback
    const at88 = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: 8,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 2,
      rival: 1
    });
    assert.equal(at88.percent, 88);
    assert.equal(at88.tier, 'rollback');

    // Reporters=4 (5 pts) => 10+10+5+15+20+15+8 = 83 -> review (below 85)
    const at83 = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: 4,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 2,
      rival: 1
    });
    assert.equal(at83.percent, 83);
    assert.equal(at83.tier, 'review');

    // Reporters=5 (Math.round(10*5/8)=6 pts) => 10+10+6+15+20+15+8 = 84 -> STILL review
    const at84 = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: 5,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 2,
      rival: 1
    });
    assert.equal(at84.percent, 84);
    assert.equal(at84.tier, 'review');

    // Exact 85 with valid reproduction: probe (10) + isolated (0) + reporters=4 (5) + recent (15) + codeOnly (20) + own=yes (15) + rival=0 (20) = 85 -> rollback (inclusive!)
    const at85 = scoreEvidence({
      reproduced: true,
      signature: {},
      reporters: 4,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 2,
      rival: 0
    });
    assert.equal(at85.percent, 85);
    assert.equal(at85.tier, 'rollback');
    assert.equal(at85.rollbackEligible, true);

    // Same 85 score when probe did NOT reproduce is kept visible at 85% but downgraded to review by the eligibility guard.
    const at85NoRepro = scoreEvidence({
      reproduced: false,
      signature: { route: '/checkout' },
      reporters: 4,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 2,
      rival: 0
    });
    assert.equal(at85NoRepro.percent, 85);
    assert.equal(at85NoRepro.tier, 'review');
    assert.equal(at85NoRepro.rollbackEligible, false);
    assert.match(at85NoRepro.ineligibleReason ?? '', /did not reproduce/i);
  });

  it('enforces exact 49 vs 50 review/escalate boundary', () => {
    // 10 (probe) + 10 (isolated) + 10 (reporters=8) + 15 (recent) + 0 (code) + 0 (own=0) + 0 = 45 -> escalate
    const at45 = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: 8,
      firstFailureTs: NOW,
      suspect,
      codeNamed: [],
      own: 0,
      rival: 0
    });
    assert.equal(at45.percent, 45);
    assert.equal(at45.tier, 'escalate');

    // 10 + 10 + 6 (reporters=5) + 15 + 8 (codeAmong) + 0 + 0 = 49 -> escalate
    const at49 = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: 5,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v42', 'v43'],
      own: 0,
      rival: 1
    });
    assert.equal(at49.percent, 49);
    assert.equal(at49.tier, 'escalate');

    // 10 + 10 + 7? Use reporters=8 (10): 0 + 10 + 10 + 15 + 8 + 0 + 0 = 43; add own=1 (8) -> 51 -> review
    // Exact 50: probe (10) + isolated (0) + reporters=4 (5) + recent (15) + codeOnly (20) + own=0 + rival=0 = 50 -> review
    const at50 = scoreEvidence({
      reproduced: true,
      signature: {},
      reporters: 4,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 0,
      rival: 0
    });
    assert.equal(at50.percent, 50);
    assert.equal(at50.tier, 'review');
  });

  it('always escalates when there is no suspect deploy', () => {
    const res = scoreEvidence({
      reproduced: true,
      signature: { city: 'Sydney' },
      reporters: 12,
      firstFailureTs: NOW,
      suspect: undefined,
      codeNamed: [],
      own: -1,
      rival: 0
    });
    assert.equal(res.percent, 30);
    assert.equal(res.tier, 'escalate');
  });

  it('never rewards an unavailable reviewer rating (own=0, rival=2)', () => {
    const res = scoreEvidence({
      reproduced: true,
      signature: { route: '/search' },
      reporters: 8,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 0,
      rival: 2
    });
    assert.equal(res.percent, 65);
    assert.equal(res.tier, 'review');
    const ownRow = res.evidence.find((e) => e.label.includes("suspect's diff explains"))!;
    const rivalRow = res.evidence.find((e) => e.label.includes('another recent deploy'))!;
    assert.equal(ownRow.points, 0);
    assert.equal(rivalRow.points, 0);
  });

  it('ignores non-live or duplicate version mentions in Code agent text', () => {
    assert.deepEqual(extractCodeNamed('v43 broke it, maybe v43 or old v40 or ghost v99', ['v42', 'v43']), ['v43']);
  });
});

describe('Approval gate boundaries & elimination policy', () => {
  const deploys: Deploy[] = [
    makeDeploy('v42', 1, 'theo', 'Checkout summary', 'diff'),
    makeDeploy('v43', 0.5, 'noor', 'Checkout tax', 'diff')
  ];

  it('refuses approval when no incident or not awaiting_approval', () => {
    assert.equal(validateApproval(null, deploys, 'v43').ok, false);
    assert.equal(validateApproval(makeIncident({ status: 'investigating' }), deploys, 'v43').ok, false);
    assert.equal(validateApproval(makeIncident({ status: 'resolved' }), deploys, 'v43').ok, false);
  });

  it('refuses approval in escalate tier even if a live version is supplied', () => {
    const inc = makeIncident({ tier: 'escalate', suspect_version: undefined });
    assert.equal(validateApproval(inc, deploys, 'v43').ok, false);
  });

  it('refuses approval for a non-suspect deploy in rollback tier', () => {
    const inc = makeIncident({ tier: 'rollback', suspect_version: 'v43' });
    assert.equal(validateApproval(inc, deploys, 'v42').ok, false);
    assert.equal(validateApproval(inc, deploys, null).ok, true);
  });

  it('refuses approval for an already rolled-back deploy', () => {
    const rolled: Deploy[] = deploys.map((d) => (d.version === 'v43' ? { ...d, rolled_back: true } : d));
    const inc = makeIncident({ tier: 'rollback', suspect_version: 'v43' });
    assert.equal(validateApproval(inc, rolled, 'v43').ok, false);
  });

  it('allows any live candidate in review tier and eliminates properly on wrong rollback', () => {
    const inc = makeIncident({ tier: 'review', suspect_version: 'v43', candidates: ['v42', 'v43'] });
    const pickOther = validateApproval(inc, deploys, 'v42');
    assert.equal(pickOther.ok, true);

    const afterFirst = deploys.map((d) => (d.version === 'v42' ? { ...d, rolled_back: true } : d));
    const step1 = nextEliminationState(inc, afterFirst, 'v42');
    assert.equal(step1.nextSuspect, 'v43');
    assert.equal(step1.nextTier, 'rollback');

    const afterBoth = afterFirst.map((d) => (d.version === 'v43' ? { ...d, rolled_back: true } : d));
    const step2 = nextEliminationState(inc, afterBoth, 'v43');
    assert.equal(step2.nextSuspect, undefined);
    assert.equal(step2.nextTier, 'escalate');
  });
});

describe('Synthetic scenario detection & local deterministic investigator pipeline', () => {
  function runScenario(index: number) {
    const scenario = SCENARIOS[index];
    const baseline = BASELINE_DEPLOYS.map((d, i) => makeDeploy(`v${40 + i}`, d.minutesAgo, d.author, d.summary, d.diff));
    const pair = scenario.deploy
      ? [
          { ...scenario.deploy, bad: true },
          { ...(scenario.decoy ?? DECOYS[0]), bad: false }
        ]
      : DECOYS.slice(0, 2).map((d) => ({ ...d, bad: false }));
    const shipped = pair.map((p, i) => makeDeploy(`v${42 + i}`, (2 - i) * 0.1, p.author, p.summary, p.diff));
    const deploys = [...baseline, ...shipped];

    const signature = scenario.match;
    const pattern = `${describeSignature(signature)}. Error: ${scenario.error}`;
    const b: Breakdown = {
      windowSeconds: 60,
      totalVisits: 120,
      totalFailures: 14,
      reporters: 10,
      firstFailureTs: NOW,
      byCity: signature.city
        ? [{ value: signature.city, visits: 20, failures: 14 }, { value: 'London', visits: 100, failures: 0 }]
        : [{ value: 'London', visits: 40, failures: 5 }, { value: 'Toronto', visits: 40, failures: 5 }, { value: 'Tokyo', visits: 40, failures: 4 }],
      byBrowser: signature.browser
        ? [{ value: signature.browser, visits: 24, failures: 14 }, { value: 'Chrome', visits: 96, failures: 0 }]
        : [{ value: 'Chrome', visits: 60, failures: 7 }, { value: 'Safari', visits: 60, failures: 7 }],
      byRoute: signature.route
        ? [{ value: signature.route, visits: 30, failures: 14 }, { value: '/home', visits: 90, failures: 0 }]
        : [{ value: '/home', visits: 40, failures: 5 }, { value: '/search', visits: 40, failures: 5 }, { value: '/login', visits: 40, failures: 4 }],
      errors: [{ error: scenario.error, count: 14 }]
    };

    const detected = detectSignature(b);
    const traffic = localTrafficAgent(b);
    const deploy = localDeployAgent(deploys, b);
    const code = localCodeAgent(deploys, pattern);
    const verdict = localCoordinator(deploys, pattern, { Traffic: traffic.text, Deploy: deploy.text, Code: code.text });
    const live = deploys.filter((d) => !d.rolled_back);
    const codeNamed = extractCodeNamed(code.text, live.map((d) => d.version));
    const suspect = live.find((d) => d.version === verdict.suspect_version);
    const recent = live.filter((d) => d.ts >= b.firstFailureTs - 10 * 60_000);
    const rank = { yes: 2, partly: 1, no: 0 };
    let own = -1;
    let rival = 0;
    if (suspect) {
      const reviews = recent.map((d) => ({ version: d.version, ...localReviewerAgent(d, pattern) }));
      for (const r of reviews) {
        if (r.version === suspect.version) own = rank[r.verdict];
        else rival = Math.max(rival, rank[r.verdict]);
      }
      if (own < 0) own = 0;
    }
    const scored = scoreEvidence({
      reproduced: true,
      signature: detected,
      reporters: b.reporters,
      firstFailureTs: b.firstFailureTs,
      suspect,
      codeNamed,
      own,
      rival
    });
    return { detected, verdict, scored, suspect, deploys };
  }

  it('reaches rollback tier (>=85) for clear bad-deploy scenarios 0, 1, and 2', () => {
    for (const idx of [0, 1, 2]) {
      const res = runScenario(idx);
      assert.deepEqual(res.detected, SCENARIOS[idx].match);
      assert.equal(res.suspect?.version, 'v42');
      assert.equal(res.scored.tier, 'rollback');
      assert.ok(res.scored.percent >= 85, `Expected scenario ${idx} >= 85, got ${res.scored.percent}`);
    }
  });

  it('refuses one-click rollback on ambiguous scenario 3 (review tier)', () => {
    const res = runScenario(3);
    assert.deepEqual(res.detected, { route: '/checkout' });
    assert.equal(res.scored.tier, 'review');
    assert.ok(res.scored.percent < 85 && res.scored.percent >= 50, `Unexpected review score: ${res.scored.percent}`);
  });

  it('refuses rollback entirely on non-deploy scenario 4 (escalate tier)', () => {
    const res = runScenario(4);
    assert.deepEqual(res.detected, { city: 'Sydney' });
    assert.equal(res.verdict.suspect_version, 'none');
    assert.equal(res.scored.tier, 'escalate');
    assert.ok(res.scored.percent < 50);
  });
});

describe('Contradictory and incomplete evidence policy checks', () => {
  const suspect = makeDeploy('v43', 1, 'priya', 'Payments routing', 'pay-gw-pool-c');

  it('ignores explicitly ruled-out or negated deploys in extractCodeNamed', () => {
    assert.deepEqual(
      extractCodeNamed('Ruled out v43: diff only updates comments and is not the cause.', ['v42', 'v43']),
      []
    );
    assert.deepEqual(
      extractCodeNamed('v43 is not the cause; v42 is unrelated to the outage.', ['v42', 'v43']),
      []
    );
    // Contrastive clause used by ambiguous scenario 3 must still extract both candidates
    assert.deepEqual(
      extractCodeNamed('No diff directly explains the error, though v42 and v43 touch the affected area.', ['v42', 'v43']),
      ['v42', 'v43']
    );
  });

  it('drops misleadingly ruled-out code attribution below rollback threshold (100% -> 80% review)', () => {
    const codeNamed = extractCodeNamed('Ruled out v43: unrelated config comment.', ['v42', 'v43']);
    const res = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: 8,
      firstFailureTs: NOW,
      suspect,
      codeNamed,
      own: 2,
      rival: 0
    });
    assert.deepEqual(codeNamed, []);
    assert.equal(res.percent, 80);
    assert.equal(res.tier, 'review');
  });

  it('caps conflicting or contradicting independent reviewer evidence in review tier', () => {
    // Rival also rated YES (own=2, rival=2) -> rival pts = 0 -> 80/review
    const bothYes = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: 8,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 2,
      rival: 2
    });
    assert.equal(bothYes.percent, 80);
    assert.equal(bothYes.tier, 'review');

    // Suspect rated NO (own=0, rival=0) -> 65/review
    const suspectNo = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: 8,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 0,
      rival: 0
    });
    assert.equal(suspectNo.percent, 65);
    assert.equal(suspectNo.tier, 'review');

    // Unavailable reviewer with suspect present (own=-1) -> 65/review
    const missingReview = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: 8,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: -1,
      rival: 0
    });
    assert.equal(missingReview.percent, 65);
    assert.equal(missingReview.tier, 'review');
  });

  it('bars rollback on failed reproduction and malformed critical evidence while keeping finite score visible', () => {
    // Failed reproduction with every other signal maxed: score remains 90%, tier downgraded to review
    const noRepro = scoreEvidence({
      reproduced: false,
      signature: { city: 'Toronto', route: '/checkout' },
      reporters: 8,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 2,
      rival: 0
    });
    assert.equal(noRepro.percent, 90);
    assert.equal(noRepro.tier, 'review');
    assert.equal(noRepro.rollbackEligible, false);
    assert.match(noRepro.ineligibleReason ?? '', /did not reproduce/i);

    // Non-finite reporters: finite 90% score preserved (0/10 invalid), tier escalated
    const nanReporters = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: Number.NaN,
      firstFailureTs: NOW,
      suspect,
      codeNamed: ['v43'],
      own: 2,
      rival: 0
    });
    assert.equal(Number.isFinite(nanReporters.confidence), true);
    assert.equal(nanReporters.percent, 90);
    assert.equal(nanReporters.tier, 'escalate');
    assert.equal(nanReporters.rollbackEligible, false);
    assert.match(nanReporters.ineligibleReason ?? '', /reporter count/i);
    const repRow = nanReporters.evidence.find((e) => e.label.includes('Independent user reports'))!;
    assert.equal(repRow.points, 0);
    assert.match(repRow.label, /invalid/i);

    // Non-finite firstFailureTs: finite 85% score preserved (0/15 timing), tier escalated
    const nanFirstFailure = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: 8,
      firstFailureTs: Number.NaN,
      suspect,
      codeNamed: ['v43'],
      own: 2,
      rival: 0
    });
    assert.equal(nanFirstFailure.percent, 85);
    assert.equal(nanFirstFailure.tier, 'escalate');
    assert.equal(nanFirstFailure.rollbackEligible, false);
    assert.match(nanFirstFailure.ineligibleReason ?? '', /first failure timestamp/i);

    // Non-finite suspect.ts: finite 85% score preserved (0/15 timing), tier escalated
    const badSuspect = { ...suspect, ts: Number.NaN };
    const nanSuspectTs = scoreEvidence({
      reproduced: true,
      signature: { route: '/checkout' },
      reporters: 8,
      firstFailureTs: NOW,
      suspect: badSuspect,
      codeNamed: ['v43'],
      own: 2,
      rival: 0
    });
    assert.equal(nanSuspectTs.percent, 85);
    assert.equal(nanSuspectTs.tier, 'escalate');
    assert.equal(nanSuspectTs.rollbackEligible, false);
    assert.match(nanSuspectTs.ineligibleReason ?? '', /suspect deploy timestamp/i);
  });

  it('refuses approval override when confidence is non-finite, reproduction failed, or eligibility guard fired', () => {
    const nanInc = makeIncident({ confidence: Number.NaN, tier: 'rollback', suspect_version: 'v43' });
    const nanCheck = validateApproval(nanInc, [suspect], 'v43');
    assert.equal(nanCheck.ok, false);
    if (!nanCheck.ok) assert.match(nanCheck.error, /invalid/i);

    const noReproInc = makeIncident({ reproduced: false, confidence: 0.9, tier: 'rollback', suspect_version: 'v43' });
    const noReproCheck = validateApproval(noReproInc, [suspect], 'v43');
    assert.equal(noReproCheck.ok, false);
    if (!noReproCheck.ok) assert.match(noReproCheck.error, /did not reproduce/i);

    const guardedInc = makeIncident({
      reproduced: true,
      confidence: 0.9,
      tier: 'review',
      suspect_version: 'v43',
      candidates: ['v43'],
      rollback_ineligible_reason: 'Malformed critical evidence: reporter count is not finite.'
    });
    const guardedCheck = validateApproval(guardedInc, [suspect], 'v43');
    assert.equal(guardedCheck.ok, false);
    if (!guardedCheck.ok) assert.match(guardedCheck.error, /reporter count/i);
  });
});

describe('Negative reporter count is invalid critical evidence', () => {
  const suspect = makeDeploy('v43', 1, 'priya', 'Payments routing', 'pay-gw-pool-c');
  const base = {
    reproduced: true,
    signature: { route: '/checkout' },
    firstFailureTs: NOW,
    suspect,
    codeNamed: ['v43'],
    own: 2,
    rival: 0
  };

  it('fails closed: escalates, is not rollback eligible, and cannot be approved', () => {
    for (const reporters of [-1, -5]) {
      const res = scoreEvidence({ ...base, reporters });
      assert.equal(res.tier, 'escalate');
      assert.equal(res.rollbackEligible, false);
      assert.match(res.ineligibleReason ?? '', /reporter count is negative/);
      const incident = makeIncident({
        tier: res.tier,
        confidence: res.confidence,
        rollback_ineligible_reason: res.ineligibleReason
      });
      assert.equal(validateApproval(incident, [suspect], 'v43').ok, false);
    }
  });

  it('keeps zero and positive reporter counts eligible', () => {
    assert.equal(scoreEvidence({ ...base, reporters: 0 }).tier, 'rollback');
    assert.equal(scoreEvidence({ ...base, reporters: 8 }).percent, 100);
  });
});

describe('validateApproval fail-closed guards for missing or invalid fields', () => {
  const suspect = makeDeploy('v43', 1, 'priya', 'Payments routing', 'pay-gw-pool-c');

  it('refuses approval when tier or status is missing or unknown', () => {
    const missingTier = makeIncident({ tier: undefined });
    assert.equal(validateApproval(missingTier, [suspect], 'v43').ok, false);

    const badTier = makeIncident({ tier: 'unknown' as Incident['tier'] });
    assert.equal(validateApproval(badTier, [suspect], 'v43').ok, false);

    const missingStatus = makeIncident({ status: undefined as unknown as Incident['status'] });
    assert.equal(validateApproval(missingStatus, [suspect], 'v43').ok, false);
  });

  it('refuses approval when reproduced is missing or not true', () => {
    const missingRepro = makeIncident({ reproduced: undefined as unknown as boolean });
    const check = validateApproval(missingRepro, [suspect], 'v43');
    assert.equal(check.ok, false);
    if (!check.ok) assert.match(check.error, /did not reproduce/i);
  });

  it('refuses non-finite or out-of-range confidence while allowing undefined for elimination', () => {
    for (const badConf of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.1, 1.01]) {
      const inc = makeIncident({ confidence: badConf });
      const check = validateApproval(inc, [suspect], 'v43');
      assert.equal(check.ok, false, `Expected confidence=${badConf} to be refused`);
      if (!check.ok) assert.match(check.error, /invalid/i);
    }
    // Elimination flow intentionally clears confidence to undefined before next suspect approval.
    assert.equal(validateApproval(makeIncident({ confidence: undefined }), [suspect], 'v43').ok, true);
  });
});

describe('Runtime evidence domain guards (reporters, reviewer ratings, reproduced, detectSignature)', () => {
  const suspect = makeDeploy('v43', 1, 'priya', 'Payments routing', 'pay-gw-pool-c');
  const base = {
    reproduced: true,
    signature: { route: '/checkout' },
    reporters: 8,
    firstFailureTs: NOW,
    suspect,
    codeNamed: ['v43'],
    own: 2,
    rival: 0
  };

  it('rejects fractional, unsafe, and non-numeric reporter counts', () => {
    for (const reporters of [0.5, 4.5, 7.9, Number.MAX_SAFE_INTEGER + 1, '8' as unknown as number]) {
      const res = scoreEvidence({ ...base, reporters });
      assert.equal(res.tier, 'escalate', `Expected escalate for reporters=${String(reporters)}`);
      assert.equal(res.rollbackEligible, false);
      assert.match(res.ineligibleReason ?? '', /reporter count/i);
      const repRow = res.evidence.find((e) => e.label.includes('Independent user reports'))!;
      assert.equal(repRow.points, 0);
      assert.match(repRow.label, /invalid/i);
      const inc = makeIncident({
        tier: res.tier,
        confidence: res.confidence,
        rollback_ineligible_reason: res.ineligibleReason
      });
      assert.equal(validateApproval(inc, [suspect], 'v43').ok, false);
    }
  });

  it('rejects invalid own/rival reviewer ratings and never awards comparison points', () => {
    for (const own of [-2, 3, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2' as unknown as number]) {
      const res = scoreEvidence({ ...base, own, rival: 0 });
      assert.equal(res.tier, 'escalate', `Expected escalate for own=${String(own)}`);
      assert.equal(res.rollbackEligible, false);
      assert.match(res.ineligibleReason ?? '', /reviewer rating \(own\)/i);
      const ownRow = res.evidence[5];
      const compRow = res.evidence[6];
      assert.equal(ownRow.points, 0);
      assert.match(ownRow.label, /invalid/i);
      assert.equal(compRow.points, 0);
      assert.match(compRow.label, /invalid/i);
      const inc = makeIncident({
        tier: res.tier,
        confidence: res.confidence,
        rollback_ineligible_reason: res.ineligibleReason
      });
      assert.equal(validateApproval(inc, [suspect], 'v43').ok, false);
    }

    for (const rival of [-1, -5, 3, 0.5, Number.NaN, Number.POSITIVE_INFINITY, '0' as unknown as number]) {
      // Previously own=2, rival=-1 or rival=-5 awarded 8 comparison points via own > rival.
      const res = scoreEvidence({ ...base, own: 2, rival });
      assert.equal(res.tier, 'escalate', `Expected escalate for rival=${String(rival)}`);
      assert.equal(res.rollbackEligible, false);
      assert.match(res.ineligibleReason ?? '', /rival reviewer rating/i);
      const compRow = res.evidence[6];
      assert.equal(compRow.points, 0);
      assert.match(compRow.label, /invalid/i);
      const inc = makeIncident({
        tier: res.tier,
        confidence: res.confidence,
        rollback_ineligible_reason: res.ineligibleReason
      });
      assert.equal(validateApproval(inc, [suspect], 'v43').ok, false);
    }
  });

  it('rejects non-boolean reproduced values without awarding probe points', () => {
    for (const reproduced of ['true', 'false', 1, 0, {}, null, undefined] as unknown as boolean[]) {
      const res = scoreEvidence({ ...base, reproduced });
      assert.equal(res.tier, 'escalate', `Expected escalate for reproduced=${String(reproduced)}`);
      assert.equal(res.rollbackEligible, false);
      assert.match(res.ineligibleReason ?? '', /reproduction flag must be a boolean/i);
      assert.equal(res.evidence[0].points, 0);
      assert.match(res.evidence[0].label, /invalid/i);
      const inc = makeIncident({
        reproduced,
        tier: res.tier,
        confidence: res.confidence,
        rollback_ineligible_reason: res.ineligibleReason
      });
      assert.equal(validateApproval(inc, [suspect], 'v43').ok, false);
    }
  });

  it('detectSignature finds dominant values regardless of row ordering', () => {
    const unsorted: Breakdown = {
      windowSeconds: 60,
      totalVisits: 120,
      totalFailures: 14,
      reporters: 10,
      firstFailureTs: NOW,
      byCity: [
        { value: 'London', visits: 100, failures: 0 },
        { value: 'Toronto', visits: 20, failures: 14 }
      ],
      byBrowser: [
        { value: 'Chrome', visits: 60, failures: 7 },
        { value: 'Safari', visits: 60, failures: 7 }
      ],
      byRoute: [
        { value: '/home', visits: 90, failures: 0 },
        { value: '/checkout', visits: 30, failures: 14 }
      ],
      errors: [{ error: '502 Bad Gateway', count: 14 }]
    };
    assert.deepEqual(detectSignature(unsorted), { city: 'Toronto', route: '/checkout' });
  });

  it('detectSignature fails closed on contradictory or malformed breakdown counts', () => {
    const valid: Breakdown = {
      windowSeconds: 60,
      totalVisits: 120,
      totalFailures: 14,
      reporters: 10,
      firstFailureTs: NOW,
      byCity: [
        { value: 'Toronto', visits: 20, failures: 14 },
        { value: 'London', visits: 100, failures: 0 }
      ],
      byBrowser: [
        { value: 'Chrome', visits: 60, failures: 7 },
        { value: 'Safari', visits: 60, failures: 7 }
      ],
      byRoute: [
        { value: '/checkout', visits: 30, failures: 14 },
        { value: '/home', visits: 90, failures: 0 }
      ],
      errors: [{ error: '502 Bad Gateway', count: 14 }]
    };

    const badCases: Array<[string, Breakdown]> = [
      ['totalFailures > totalVisits', { ...valid, totalVisits: 10, totalFailures: 14 }],
      ['fractional totalFailures', { ...valid, totalFailures: 14.5 }],
      ['NaN totalVisits', { ...valid, totalVisits: Number.NaN }],
      ['row failures > row visits', { ...valid, byCity: [{ value: 'Toronto', visits: 10, failures: 14 }, { value: 'London', visits: 110, failures: 0 }] }],
      ['negative row failures', { ...valid, byBrowser: [{ value: 'Chrome', visits: 60, failures: -1 }, { value: 'Safari', visits: 60, failures: 14 }] }],
      ['fractional row visits', { ...valid, byRoute: [{ value: '/checkout', visits: 30.5, failures: 14 }, { value: '/home', visits: 89, failures: 0 }] }],
      ['duplicate dimension values', { ...valid, byCity: [{ value: 'Toronto', visits: 10, failures: 7 }, { value: 'Toronto', visits: 10, failures: 7 }] }],
      ['sum of failures > totalFailures', { ...valid, byCity: [{ value: 'Toronto', visits: 20, failures: 14 }, { value: 'London', visits: 100, failures: 1 }] }],
      ['sum of visits > totalVisits', { ...valid, byCity: [{ value: 'Toronto', visits: 21, failures: 14 }, { value: 'London', visits: 100, failures: 0 }] }],
      ['empty dimension value', { ...valid, byCity: [{ value: '', visits: 20, failures: 14 }, { value: 'London', visits: 100, failures: 0 }] }],
      ['non-array table', { ...valid, byBrowser: null as unknown as Breakdown['byBrowser'] }]
    ];

    for (const [label, b] of badCases) {
      assert.deepEqual(detectSignature(b), {}, `Expected fail-closed empty signature for: ${label}`);
    }
  });
});
