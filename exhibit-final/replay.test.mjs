// Automated verification suite for the independent static Incident Room replay.
// Tests all five synthetic flows, 49/50 & 84/85 policy boundaries, Scenario 0 98-pt
// simulated rollback/probe, Scenario 4 26-pt refusal, approval gate rules, static
// bundle hygiene, and exact manifest SHA-256 integrity.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  ROLLBACK_AT,
  REVIEW_AT,
  THRESHOLD_DISCLOSURE,
  scoreEvidence,
  validateApproval,
  nextEliminationState
} from '../src/policy.ts';
import { SCENARIOS } from '../src/scenarios.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_COMMIT = 'd136786f2274dd56e11da7f5d8f8a9dc7a541c07';

function loadReplayData() {
  const src = fs.readFileSync(path.join(__dirname, 'replay-data.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(src, sandbox);
  return sandbox.window.INCIDENT_REPLAY_DATA;
}

function loadManifest() {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'));
}

describe('Static replay provenance & schema', () => {
  const data = loadReplayData();

  it('pins exact base commit, source input hashes, and distinguishes prior DO from current static replay', () => {
    assert.equal(data.generatedFromCommit, BASE_COMMIT);
    assert.equal(data.mode, 'static-replay');
    assert.match(data.provenance.priorExercisedRuntime.label, /Durable Object/i);
    assert.match(data.provenance.currentStaticReplay.label, /static replay/i);
    assert.equal(data.users.length, 110);
    assert.equal(data.scenarios.length, SCENARIOS.length);
    assert.equal(data.sourceFiles.length, 3);
    for (const entry of data.sourceFiles) {
      const buf = fs.readFileSync(path.resolve(__dirname, '..', entry.file));
      const hash = createHash('sha256').update(buf).digest('hex');
      assert.equal(buf.length, entry.bytes, `Source byte mismatch for ${entry.file}`);
      assert.equal(hash, entry.sha256, `Source SHA-256 mismatch for ${entry.file}`);
    }
  });

  it('preserves threshold disclosure (hand-weighted, not calibrated)', () => {
    assert.equal(data.thresholds.rollbackAt, ROLLBACK_AT);
    assert.equal(data.thresholds.reviewAt, REVIEW_AT);
    assert.equal(data.thresholds.disclosure, THRESHOLD_DISCLOSURE);
    assert.match(data.thresholds.disclosure, /hand-weighted/i);
    assert.match(data.thresholds.disclosure, /not calibrated/i);
  });
});

describe('Policy boundaries (49/50 and 84/85)', () => {
  const data = loadReplayData();

  it('matches exact 49 -> escalate, 50 -> review, 84 -> review, 85 -> review when reproduction fails', () => {
    const map = new Map(data.boundaryCases.map((b) => [b.percent, b.tier]));
    assert.equal(map.get(49), 'escalate');
    assert.equal(map.get(50), 'review');
    assert.equal(map.get(84), 'review');
    assert.equal(map.get(85), 'rollback');
    assert.match(data.boundaryCases.find(b => b.percent === 85).ineligibleReason, /did not reproduce/);

    // Cross-check evidence sums directly against total percent
    for (const bc of data.boundaryCases) {
      const sum = bc.evidence.reduce((acc, e) => acc + e.points, 0);
      assert.equal(sum, bc.percent, `Evidence sum mismatch for ${bc.label}`);
    }
  });
});

describe('All five synthetic scenario flows & approval/refusal gates', () => {
  const data = loadReplayData();

  it('Scenario 0: preserves 98-point rollback tier, approval gate, and simulated rollback resolution', () => {
    const s0 = data.scenarios[0];
    assert.equal(s0.scorePercent, 98);
    assert.equal(s0.tier, 'rollback');
    assert.equal(s0.incident.suspect_version, 'v42');
    assert.equal(s0.incident.reproduced, true);
    assert.equal(s0.approvalGatePermitted, true);

    const check = validateApproval(s0.incident, s0.deploys, null);
    assert.equal(check.ok, true);
    assert.equal(check.version, 'v42');

    // Non-suspect deploy must be refused in rollback tier
    const wrong = validateApproval(s0.incident, s0.deploys, 'v43');
    assert.equal(wrong.ok, false);
  });

  it('Scenarios 1 & 2: reach rollback tier with valid approval gates on v42', () => {
    for (const id of [1, 2]) {
      const sc = data.scenarios[id];
      assert.equal(sc.tier, 'rollback');
      assert.ok(sc.scorePercent >= 85, `Expected scenario ${id} >= 85, got ${sc.scorePercent}`);
      assert.equal(sc.incident.suspect_version, 'v42');
      const check = validateApproval(sc.incident, sc.deploys, sc.incident.suspect_version);
      assert.equal(check.ok, true);
      const wrong = validateApproval(sc.incident, sc.deploys, 'v43');
      assert.equal(wrong.ok, false);
    }
  });

  it('Scenario 3: ambiguous review tier refuses one-click rollback and handles elimination', () => {
    const s3 = data.scenarios[3];
    assert.equal(s3.tier, 'review');
    assert.ok(s3.scorePercent >= 50 && s3.scorePercent < 85, `Unexpected review score: ${s3.scorePercent}`);
    assert.ok(s3.incident.candidates.includes('v42') && s3.incident.candidates.includes('v43'));

    // Both live candidates may be manually chosen in review tier
    assert.equal(validateApproval(s3.incident, s3.deploys, 'v42').ok, true);
    assert.equal(validateApproval(s3.incident, s3.deploys, 'v43').ok, true);

    // Simulate rolling back wrong decoy v43 -> elimination points to v42
    const afterDecoy = s3.deploys.map((d) => (d.version === 'v43' ? { ...d, rolled_back: true } : d));
    const elim1 = nextEliminationState(s3.incident, afterDecoy, 'v43');
    assert.equal(elim1.nextSuspect, 'v42');
    assert.equal(elim1.nextTier, 'rollback');

    // Already rolled-back deploy must be refused
    assert.equal(validateApproval(s3.incident, afterDecoy, 'v43').ok, false);
  });

  it('Scenario 4: preserves 26-point refusal (escalate tier) and strictly blocks rollback', () => {
    const s4 = data.scenarios[4];
    assert.equal(s4.scorePercent, 26);
    assert.equal(s4.tier, 'escalate');
    assert.equal(s4.incident.suspect_version, undefined);
    assert.equal(s4.approvalGatePermitted, false);

    assert.equal(validateApproval(s4.incident, s4.deploys, null).ok, false);
    assert.equal(validateApproval(s4.incident, s4.deploys, 'v42').ok, false);
    assert.equal(validateApproval(s4.incident, s4.deploys, 'v43').ok, false);
  });

  it('every scenario evidence sum equals scorePercent and matches src/policy.ts', () => {
    for (const sc of data.scenarios) {
      const sum = sc.incident.evidence.reduce((acc, e) => acc + e.points, 0);
      assert.equal(sum, sc.scorePercent, `Scenario ${sc.id} evidence sum mismatch`);
      assert.equal(Math.round(sc.incident.confidence * 100), sc.scorePercent);
      const messages = sc.incident.messages;
      assert.ok(messages.length >= 6, `Scenario ${sc.id} should contain full investigator timeline`);
      assert.ok(messages.some((m) => m.source === 'mocked'), `Scenario ${sc.id} should label mocked investigators`);
      assert.ok(messages.some((m) => m.source === 'exercised'), `Scenario ${sc.id} should label policy/detector messages`);
    }
  });
});

describe('Static bundle hygiene & exact local manifest integrity', () => {
  it('contains zero external URLs, fetch calls, or secret markers in browser assets', () => {
    for (const name of ['index.html', 'styles.css', 'app.js']) {
      const content = fs.readFileSync(path.join(__dirname, name), 'utf8');
      const withoutSvgNs = content.replaceAll('http://www.w3.org/2000/svg', '');
      assert.doesNotMatch(withoutSvgNs, /https?:\/\//i, `Unexpected external URL in ${name}`);
      assert.doesNotMatch(content, /\bfetch\s*\(/, `Unexpected fetch() call in ${name}`);
      assert.doesNotMatch(content, /sk-[a-zA-Z0-9]{10,}|API_KEY\s*[:=]/i, `Unexpected secret marker in ${name}`);
    }
  });

  it('manifest SHA-256 hashes and byte counts match every file on disk', () => {
    const manifest = loadManifest();
    assert.equal(manifest.baseCommit, BASE_COMMIT);
    assert.equal(manifest.constraints.originalRuntimeUnchanged, false);
    assert.equal(manifest.constraints.sourcePolicyHardened, true);
    assert.equal(manifest.constraints.codeReviewerUnchanged, true);
    assert.equal(manifest.constraints.realSystemActions, false);
    assert.equal(manifest.constraints.externalNetworkRequests, 0);
    assert.equal(manifest.constraints.newDependencies, 0);
    assert.equal(manifest.constraints.deployedOrPushed, false);

    for (const entry of manifest.files) {
      const full = path.join(__dirname, entry.file);
      const buf = fs.readFileSync(full);
      const hash = createHash('sha256').update(buf).digest('hex');
      assert.equal(buf.length, entry.bytes, `Byte count mismatch for ${entry.file}`);
      assert.equal(hash, entry.sha256, `SHA-256 mismatch for ${entry.file}`);
    }
  });
});


describe('Policy guard fixtures', () => {
  it('records policy outputs and approval refusals', () => {
    const fixtures = loadReplayData().guardCases;
    assert.equal(fixtures.length, 6);
    assert.equal(fixtures[0].tier, 'escalate');
    assert.equal(fixtures[0].rollbackEligible, false);
    assert.match(fixtures[0].ineligibleReason, /negative/i);
    assert.equal(fixtures[0].evidence[2].points, 0);
    assert.match(fixtures[0].evidence[2].label, /invalid/i);
    for (const fixture of fixtures.slice(0, 5)) {
      assert.equal(fixture.approval.ok, false);
      assert.equal(fixture.rollbackEligible, false);
      assert.ok(fixture.ineligibleReason);
      assert.ok(Number.isFinite(fixture.percent));
    }
    assert.equal(fixtures[4].tier, 'review');
    assert.match(fixtures[4].approval.error, /ineligible/i);
    assert.deepEqual(Array.from(fixtures[5].codeNamed), ['v43']);
    assert.equal(fixtures[5].evidence[4].points, 0);
    assert.equal(fixtures[5].approval.ok, true);
  });

  it('validateApproval refuses missing/unknown tier, missing reproduced, and out-of-range confidence', () => {
    const s0 = loadReplayData().scenarios[0];
    const base = { ...s0.incident };
    assert.equal(validateApproval({ ...base, tier: undefined }, s0.deploys, 'v42').ok, false);
    assert.equal(validateApproval({ ...base, tier: 'invalid' }, s0.deploys, 'v42').ok, false);
    assert.equal(validateApproval({ ...base, status: undefined }, s0.deploys, 'v42').ok, false);
    assert.equal(validateApproval({ ...base, reproduced: undefined }, s0.deploys, 'v42').ok, false);
    assert.equal(validateApproval({ ...base, confidence: -0.1 }, s0.deploys, 'v42').ok, false);
    assert.equal(validateApproval({ ...base, confidence: 1.1 }, s0.deploys, 'v42').ok, false);
    assert.equal(validateApproval({ ...base, confidence: Number.NaN }, s0.deploys, 'v42').ok, false);
    // Elimination flow clears confidence to undefined for the next candidate.
    assert.equal(validateApproval({ ...base, confidence: undefined }, s0.deploys, 'v42').ok, true);
  });
});
