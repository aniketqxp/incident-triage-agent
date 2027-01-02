// Deterministic detection, evidence accumulation, tiering, and approval policy.
// Pure functions with zero runtime or network dependencies so the Durable Object
// and automated tests execute the exact same logic.

import type { Breakdown, Count } from './agents.ts';
import type { Deploy, Dimension } from './scenarios.ts';

export const WINDOW_MS = 60_000;
export const MIN_FAILURES = 10;
export const PROBE_ATTEMPTS = 5;
export const DIMENSIONS: Dimension[] = ['city', 'browser', 'route'];

// Hand-weighted policy thresholds (NOT calibrated statistical accuracy).
export const ROLLBACK_AT = 0.85;
export const REVIEW_AT = 0.5;
export const RECENT_DEPLOY_MS = 10 * 60_000;
export const THRESHOLD_DISCLOSURE =
  '85-point threshold is hand-weighted policy, not calibrated accuracy.';

export type Signature = Partial<Record<Dimension, string>>;
export type Tier = 'rollback' | 'review' | 'escalate';
export type MessageSource = 'exercised' | 'mocked' | 'simulated';

export interface Message {
  agent: string;
  text: string;
  ts: number;
  /** Workers AI model or local mock label; absent for plain-code agents. */
  model?: string;
  /** Whether this message came from exercised code, a mocked investigator, or a simulated actor. */
  source?: MessageSource;
}

export interface Evidence {
  label: string;
  points: number;
  max: number;
}

export interface Incident {
  id: number;
  opened_ts: number;
  resolved_ts?: number;
  status: 'investigating' | 'awaiting_approval' | 'resolved';
  headline: string;
  signature: Signature;
  error: string;
  messages: Message[];
  pending: string[];
  reproduced: boolean;
  suspect_version?: string;
  /** Sum of the evidence points, 0 to 1. Computed in code, not self-reported by a model. */
  confidence?: number;
  evidence?: Evidence[];
  /** How the incident is handled, decided from the confidence score. */
  tier?: Tier;
  /** Recent deploys a human may choose between in the review tier. */
  candidates?: string[];
  /** Present when rollback is barred due to failed reproduction or malformed critical evidence. */
  rollback_ineligible_reason?: string;
}

export function describeSignature(signature: Signature): string {
  const parts = [
    signature.route ? `route ${signature.route}` : 'all routes',
    signature.city ? `users in ${signature.city} only` : 'all cities',
    signature.browser ? `${signature.browser} only` : 'all browsers'
  ];
  return parts.join(', ');
}

function selectDominantCount(
  rows: Count[],
  totalVisits: number,
  totalFailures: number
): Count | null | 'invalid' {
  if (!Array.isArray(rows)) return 'invalid';
  const seen = new Set<string>();
  let sumVisits = 0;
  let sumFailures = 0;
  let top: Count | null = null;

  for (const row of rows) {
    if (
      !row ||
      typeof row.value !== 'string' ||
      row.value.length === 0 ||
      !Number.isSafeInteger(row.visits) ||
      !Number.isSafeInteger(row.failures) ||
      row.visits < 0 ||
      row.failures < 0 ||
      row.failures > row.visits ||
      seen.has(row.value)
    ) {
      return 'invalid';
    }
    seen.add(row.value);
    sumVisits += row.visits;
    sumFailures += row.failures;
    if (sumVisits > totalVisits || sumFailures > totalFailures) {
      return 'invalid';
    }
    if (!top || row.failures > top.failures) {
      top = row;
    }
  }

  return top;
}

/**
 * A dimension joins the incident signature when one value owns >=75% of failures
 * AND fails at >=2x its share of traffic.
 */
export function detectSignature(b: Breakdown): Signature {
  const signature: Signature = {};
  if (
    !b ||
    !Number.isSafeInteger(b.totalVisits) ||
    !Number.isSafeInteger(b.totalFailures) ||
    b.totalFailures <= 0 ||
    b.totalVisits <= 0 ||
    b.totalFailures > b.totalVisits
  ) {
    return signature;
  }
  const tables: Record<Dimension, Count[]> = {
    city: b.byCity,
    browser: b.byBrowser,
    route: b.byRoute
  };
  const tops: Partial<Record<Dimension, Count | null>> = {};
  for (const dimension of DIMENSIONS) {
    const top = selectDominantCount(tables[dimension], b.totalVisits, b.totalFailures);
    if (top === 'invalid') return {};
    tops[dimension] = top;
  }
  for (const dimension of DIMENSIONS) {
    const top = tops[dimension];
    if (!top) continue;
    const share = top.failures / b.totalFailures;
    const trafficShare = top.visits / b.totalVisits;
    if (trafficShare > 0 && share >= 0.75 && share / trafficShare >= 2) {
      signature[dimension] = top.value;
    }
  }
  return signature;
}

/** Extract unique live deploy version tags (e.g. v42) attributed by the Code agent,
 *  ignoring versions explicitly ruled out or negated in their local clause. */
export function extractCodeNamed(codeFindingText: string, liveVersions: string[]): string[] {
  const liveSet = new Set(liveVersions);
  const found = new Set<string>();
  const re = /\bv\d+\b/g;
  const beforeNeg = /\b(?:ruled\s+out|rule\s+out|exclud(?:e|ed|ing)|exonerat(?:e|ed|ing)|not\s+(?:caused\s+by|from|due\s+to)|unrelated\s+to|cannot\s+blame)\s+(?:the\s+)?(?:deploy\s+)?$/i;
  const afterNeg = /^\s+(?:is|was|are|were|does|did|can(?:not|'t)?)\s+(?:not|n't|unrelated)\b/i;

  let match: RegExpExecArray | null;
  while ((match = re.exec(codeFindingText)) !== null) {
    const version = match[0];
    if (!liveSet.has(version)) continue;

    // Inspect only the local clause around the mention so contrastive phrasing
    // like "No diff explains it, though v42 and v43 touch /checkout" still works.
    const prefix = codeFindingText.slice(Math.max(0, match.index - 48), match.index);
    const clauseBefore = prefix.split(/[,;:.!?]|\b(?:though|although|however|but)\b/i).pop() ?? prefix;
    const suffix = codeFindingText.slice(match.index + version.length, match.index + version.length + 36);
    const clauseAfter = suffix.split(/[,;:.!?]|\b(?:though|although|however|but)\b/i)[0] ?? suffix;

    if (beforeNeg.test(clauseBefore) || afterNeg.test(clauseAfter)) continue;
    found.add(version);
  }
  return [...found];
}

export interface ScoreInput {
  reproduced: boolean;
  signature: Signature;
  reporters: number;
  firstFailureTs: number;
  suspect?: Deploy;
  codeNamed: string[];
  /** Reviewer rating of the suspect: 2=yes, 1=partly, 0=no, -1=no suspect. */
  own: number;
  /** Highest Reviewer rating among all other recent deploys (0..2). */
  rival: number;
}

export interface ScoreResult {
  evidence: Evidence[];
  confidence: number;
  percent: number;
  tier: Tier;
  rollbackEligible: boolean;
  ineligibleReason?: string;
}

function rollbackIneligibilityReason(
  input: ScoreInput
): { malformed: boolean; reason: string } | undefined {
  if (!Number.isFinite(input.reporters)) {
    return {
      malformed: true,
      reason: 'Malformed critical evidence: reporter count is not finite.'
    };
  }
  if (input.reporters < 0) {
    return {
      malformed: true,
      reason: 'Malformed critical evidence: reporter count is negative.'
    };
  }
  if (!Number.isSafeInteger(input.reporters)) {
    return {
      malformed: true,
      reason: 'Malformed critical evidence: reporter count must be a non-negative integer.'
    };
  }
  if (!Number.isFinite(input.firstFailureTs)) {
    return {
      malformed: true,
      reason: 'Malformed critical evidence: first failure timestamp is not finite.'
    };
  }
  if (input.suspect && !Number.isFinite(input.suspect.ts)) {
    return {
      malformed: true,
      reason: 'Malformed critical evidence: suspect deploy timestamp is not finite.'
    };
  }
  if (!Number.isInteger(input.own) || input.own < -1 || input.own > 2) {
    return {
      malformed: true,
      reason: 'Malformed critical evidence: reviewer rating (own) must be an integer in -1..2.'
    };
  }
  if (!Number.isInteger(input.rival) || input.rival < 0 || input.rival > 2) {
    return {
      malformed: true,
      reason: 'Malformed critical evidence: rival reviewer rating must be an integer in 0..2.'
    };
  }
  if (typeof input.reproduced !== 'boolean') {
    return {
      malformed: true,
      reason: 'Malformed critical evidence: reproduction flag must be a boolean.'
    };
  }
  if (!input.reproduced) {
    return {
      malformed: false,
      reason: 'Probe did not reproduce the failure; rollback is ineligible.'
    };
  }
  return undefined;
}

/**
 * Computes the 0..100 hand-weighted evidence score and maps it to a handling tier.
 * This score is an explicit deterministic policy heuristic, NOT calibrated accuracy.
 */
export function scoreEvidence(input: ScoreInput): ScoreResult {
  const { reproduced, signature, reporters, firstFailureTs, suspect, codeNamed, own, rival } = input;
  const isolated = Object.keys(signature).length > 0;
  const recent =
    !!suspect &&
    Number.isFinite(firstFailureTs) &&
    Number.isFinite(suspect.ts) &&
    suspect.ts >= firstFailureTs - RECENT_DEPLOY_MS &&
    suspect.ts <= firstFailureTs + 5000;
  const codeOnly = !!suspect && codeNamed.length === 1 && codeNamed[0] === suspect.version;
  const codeAmong = !!suspect && codeNamed.includes(suspect.version);

  const validReproduced = typeof reproduced === 'boolean';
  const validReporters = Number.isSafeInteger(reporters) && reporters >= 0;
  const safeReporters = validReporters ? Math.min(1, reporters / 8) : 0;
  const validOwn = Number.isInteger(own) && own >= -1 && own <= 2;
  const validRival = Number.isInteger(rival) && rival >= 0 && rival <= 2;

  const evidence: Evidence[] = [
    {
      label: validReproduced ? 'Probe reproduced the failure' : 'Probe reproduced the failure (invalid)',
      points: validReproduced && reproduced ? 10 : 0,
      max: 10
    },
    { label: 'Failure isolated to a route, city or browser', points: isolated ? 10 : 0, max: 10 },
    {
      label: `Independent user reports (${validReporters ? reporters : 'invalid'})`,
      points: Math.round(10 * safeReporters),
      max: 10
    },
    { label: 'Suspect deployed just before failures began', points: recent ? 15 : 0, max: 15 },
    {
      label: codeOnly
        ? 'Code agent named only the suspect'
        : codeAmong
          ? 'Code agent named the suspect among several'
          : 'Code agent did not name the suspect',
      points: codeOnly ? 20 : codeAmong ? 8 : 0,
      max: 20
    },
    {
      label: !validOwn
        ? 'Reviewer agent: suspect rating invalid'
        : own < 0
          ? 'Reviewer agent: nothing to review'
          : `Reviewer agent: suspect's diff explains the failure (${['no', 'partly', 'yes'][own]})`,
      points: validOwn && own === 2 ? 15 : validOwn && own === 1 ? 8 : 0,
      max: 15
    },
    {
      label:
        !validOwn || !validRival
          ? 'Reviewer agent: comparison invalid'
          : own < 0
            ? 'Reviewer agent: no suspect to compare'
            : rival === 0
              ? 'Reviewer agent: no other recent deploy could explain it'
              : 'Reviewer agent: another recent deploy could also explain it',
      points:
        !validOwn || !validRival || own < 1
          ? 0
          : rival === 0
            ? 20
            : own > rival
              ? 8
              : 0,
      max: 20
    }
  ];

  const totalPoints = evidence.reduce((sum, e) => sum + e.points, 0);
  const confidence = totalPoints / 100;
  const safeConfidence = Number.isFinite(confidence) ? confidence : 0;
  const percent = Number.isFinite(confidence) ? Math.round(confidence * 100) : 0;
  const rawTier: Tier =
    !suspect || !Number.isFinite(confidence) || confidence < REVIEW_AT
      ? 'escalate'
      : confidence < ROLLBACK_AT
        ? 'review'
        : 'rollback';

  const guard = rollbackIneligibilityReason(input);
  const tier: Tier = guard?.malformed
    ? 'escalate'
    : guard && rawTier === 'rollback'
      ? 'review'
      : rawTier;
  const rollbackEligible = !guard && rawTier === 'rollback';

  return {
    evidence,
    confidence: safeConfidence,
    percent,
    tier,
    rollbackEligible,
    ...(guard ? { ineligibleReason: guard.reason } : {})
  };
}

export type ApprovalCheck =
  | { ok: true; deploy: Deploy; version: string }
  | { ok: false; error: string };

/** Validates whether a human approval request is permitted by policy. */
export function validateApproval(
  incident: Incident | null,
  deploys: Deploy[],
  chosen: string | null
): ApprovalCheck {
  if (
    !incident ||
    incident.status !== 'awaiting_approval' ||
    (incident.tier !== 'rollback' && incident.tier !== 'review')
  ) {
    return { ok: false, error: 'No rollback is awaiting approval.' };
  }
  if (
    incident.confidence !== undefined &&
    (!Number.isFinite(incident.confidence) || incident.confidence < 0 || incident.confidence > 1)
  ) {
    return { ok: false, error: 'Incident confidence is invalid; rollback refused.' };
  }
  if (incident.rollback_ineligible_reason) {
    return { ok: false, error: `Rollback ineligible: ${incident.rollback_ineligible_reason}` };
  }
  if (incident.reproduced !== true) {
    return { ok: false, error: 'Rollback ineligible: probe did not reproduce the failure.' };
  }
  const allowed =
    incident.tier === 'review' ? (incident.candidates ?? []) : [incident.suspect_version];
  const version = chosen ?? incident.suspect_version;
  if (!version) {
    return { ok: false, error: 'That deploy is not a rollback candidate.' };
  }
  const deploy = deploys.find((d) => d.version === version && !d.rolled_back);
  if (!deploy || !allowed.includes(version)) {
    return { ok: false, error: 'That deploy is not a rollback candidate.' };
  }
  return { ok: true, deploy, version };
}

/** Computes next suspect/tier after a human rolls back a deploy that did not resolve the fault. */
export function nextEliminationState(
  incident: Incident,
  deploys: Deploy[],
  rolledBackVersion: string
): { nextSuspect?: string; nextTier: Tier; message: string } {
  const left = (incident.candidates ?? []).filter((v) =>
    deploys.some((d) => d.version === v && !d.rolled_back)
  );
  const nextSuspect = left[left.length - 1];
  const nextTier: Tier = left.length ? 'rollback' : 'escalate';
  const message = left.length
    ? `${rolledBackVersion} was not the cause. By elimination the next suspect is ${nextSuspect}.`
    : `${rolledBackVersion} was not the cause and no recent deploys are left. No further rollback is recommended: page the on-call engineer.`;
  return { nextSuspect, nextTier, message };
}

export function formatPolicySummary(
  tier: Tier,
  percent: number,
  suspectVersion?: string,
  candidates: string[] = [],
  ineligibleReason?: string
): string {
  const reasonSuffix = ineligibleReason ? ` Guard: ${ineligibleReason}` : '';
  if (tier === 'rollback') {
    return `Policy score ${percent}/100 (hand-weighted, not calibrated). High enough for a one-click simulated rollback of ${suspectVersion}, pending human approval.`;
  }
  if (tier === 'review') {
    return `Policy score ${percent}/100 (hand-weighted, not calibrated). Refusing one-click rollback: a human should choose between ${candidates.join(' and ')}, or page the on-call.${reasonSuffix}`;
  }
  return `Policy score ${percent}/100 (hand-weighted, not calibrated). Refusing rollback due to insufficient evidence: page the on-call engineer.${reasonSuffix}`;
}
