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
}

export function describeSignature(signature: Signature): string {
  const parts = [
    signature.route ? `route ${signature.route}` : 'all routes',
    signature.city ? `users in ${signature.city} only` : 'all cities',
    signature.browser ? `${signature.browser} only` : 'all browsers'
  ];
  return parts.join(', ');
}

/**
 * A dimension joins the incident signature when one value owns >=75% of failures
 * AND fails at >=2x its share of traffic.
 */
export function detectSignature(b: Breakdown): Signature {
  const signature: Signature = {};
  if (b.totalFailures <= 0 || b.totalVisits <= 0) return signature;
  const tables: Record<Dimension, Count[]> = {
    city: b.byCity,
    browser: b.byBrowser,
    route: b.byRoute
  };
  for (const dimension of DIMENSIONS) {
    const top = tables[dimension][0];
    if (!top) continue;
    const share = top.failures / b.totalFailures;
    const trafficShare = top.visits / b.totalVisits;
    if (trafficShare > 0 && share >= 0.75 && share / trafficShare >= 2) {
      signature[dimension] = top.value;
    }
  }
  return signature;
}

/** Extract unique live deploy version tags (e.g. v42) cited by the Code agent. */
export function extractCodeNamed(codeFindingText: string, liveVersions: string[]): string[] {
  const liveSet = new Set(liveVersions);
  return [...new Set(codeFindingText.match(/v\d+/g) ?? [])].filter((v) => liveSet.has(v));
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
    suspect.ts >= firstFailureTs - RECENT_DEPLOY_MS &&
    suspect.ts <= firstFailureTs + 5000;
  const codeOnly = !!suspect && codeNamed.length === 1 && codeNamed[0] === suspect.version;
  const codeAmong = !!suspect && codeNamed.includes(suspect.version);

  const evidence: Evidence[] = [
    { label: 'Probe reproduced the failure', points: reproduced ? 10 : 0, max: 10 },
    { label: 'Failure isolated to a route, city or browser', points: isolated ? 10 : 0, max: 10 },
    {
      label: `Independent user reports (${reporters})`,
      points: Math.round(10 * Math.min(1, Math.max(0, reporters) / 8)),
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
      label:
        own < 0
          ? 'Reviewer agent: nothing to review'
          : `Reviewer agent: suspect's diff explains the failure (${['no', 'partly', 'yes'][own] ?? 'no'})`,
      points: own === 2 ? 15 : own === 1 ? 8 : 0,
      max: 15
    },
    {
      label:
        own < 0
          ? 'Reviewer agent: no suspect to compare'
          : rival === 0
            ? 'Reviewer agent: no other recent deploy could explain it'
            : 'Reviewer agent: another recent deploy could also explain it',
      points: own < 1 ? 0 : rival === 0 ? 20 : own > rival ? 8 : 0,
      max: 20
    }
  ];

  const totalPoints = evidence.reduce((sum, e) => sum + e.points, 0);
  const confidence = totalPoints / 100;
  const percent = Math.round(confidence * 100);
  const tier: Tier = !suspect || confidence < REVIEW_AT ? 'escalate' : confidence < ROLLBACK_AT ? 'review' : 'rollback';
  return { evidence, confidence, percent, tier };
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
  if (!incident || incident.status !== 'awaiting_approval' || incident.tier === 'escalate') {
    return { ok: false, error: 'No rollback is awaiting approval.' };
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

export function formatPolicySummary(tier: Tier, percent: number, suspectVersion?: string, candidates: string[] = []): string {
  if (tier === 'rollback') {
    return `Confidence ${percent}% (hand-weighted, not calibrated). High enough for a one-click simulated rollback of ${suspectVersion}, pending human approval.`;
  }
  if (tier === 'review') {
    return `Confidence ${percent}% (hand-weighted, not calibrated). Refusing one-click rollback: a human should choose between ${candidates.join(' and ')}, or page the on-call.`;
  }
  return `Confidence ${percent}% (hand-weighted, not calibrated). Refusing rollback due to insufficient evidence: page the on-call engineer.`;
}
