/**
 * Incident Room
 *
 * A Cloudflare Worker that:
 * 1. Simulates ~110 synthetic users browsing a site (POST /api/tick)
 * 2. Lets you ship a hidden bad deploy next to a harmless one (POST /api/break)
 * 3. Detects the failure cluster from the crowd's reports (plain code, no AI)
 * 4. Runs Traffic, Deploy and Code agents in parallel, then a Coordinator and
 *    an independent Reviewer. In local exhibit mode (EXHIBIT_MODE=local or no
 *    AI binding), deterministic local mocks run with zero external calls.
 * 5. Scores evidence in code (hand-weighted 85-point threshold, not calibrated)
 *    and gates remediation behind human approval or refuses on weak evidence.
 * 6. Serves a live map dashboard on GET /
 *
 * The injected fault never leaves the Durable Object: agents only see
 * observed traffic, the deploy log and diffs.
 */

import { DurableObject } from 'cloudflare:workers';
import { DASHBOARD_HTML } from './dashboard.ts';
import { trafficAgent, deployAgent, codeAgent, coordinator, reviewerAgent } from './agents.ts';
import type { Breakdown, Count, Finding } from './agents.ts';
import {
  localTrafficAgent,
  localDeployAgent,
  localCodeAgent,
  localCoordinator,
  localReviewerAgent
} from './local-agents.ts';
import {
  WINDOW_MS,
  MIN_FAILURES,
  PROBE_ATTEMPTS,
  DIMENSIONS,
  ROLLBACK_AT,
  REVIEW_AT,
  RECENT_DEPLOY_MS,
  THRESHOLD_DISCLOSURE,
  describeSignature,
  detectSignature,
  extractCodeNamed,
  scoreEvidence,
  validateApproval,
  nextEliminationState,
  formatPolicySummary
} from './policy.ts';
import type { Incident, MessageSource, Signature } from './policy.ts';
import { CITIES, BROWSERS, ROUTES, BASELINE_DEPLOYS, DECOYS, SCENARIOS, pick } from './scenarios.ts';
import type { Deploy, Dimension, Fault } from './scenarios.ts';

export interface Env {
  AI?: any;
  EXHIBIT_MODE?: string;
  WORLD: DurableObjectNamespace<World>;
}

const VISITS_PER_TICK = 16;
const MIN_TICK_GAP_MS = 600;
const FAILURE_RATE = 0.92;
const NOISE_RATE = 0.001;
const RED_MS = 12_000;

interface User {
  id: number;
  city: string;
  browser: string;
  lat: number;
  lng: number;
}

interface Visit {
  city: string;
  browser: string;
  route: string;
}

interface VisitEvent extends Visit {
  ts: number;
  user: number;
  error: string | null;
}

interface Saved {
  deploys: Deploy[];
  fault: Fault | null;
  incident: Incident | null;
  nextVersion: number;
  nextIncident: number;
}

// Seeded so every isolate builds the same users in the same places.
function seededRandom(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weighted(items: Array<{ name: string; weight: number }>, random: () => number): string {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = random() * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll < 0) return item.name;
  }
  return items[items.length - 1].name;
}

function buildUsers(): User[] {
  const random = seededRandom(5);
  const users: User[] = [];
  for (const city of CITIES) {
    for (let i = 0; i < city.users; i++) {
      users.push({
        id: users.length,
        city: city.name,
        browser: weighted(BROWSERS, random),
        lat: city.lat + (random() - 0.5) * 2.4,
        lng: city.lng + (random() - 0.5) * 3.2
      });
    }
  }
  return users;
}

const USERS = buildUsers();

function freshState(): Saved {
  const now = Date.now();
  return {
    deploys: BASELINE_DEPLOYS.map((d, i) => ({
      version: `v${40 + i}`,
      ts: now - d.minutesAgo * 60_000,
      author: d.author,
      summary: d.summary,
      diff: d.diff
    })),
    fault: null,
    incident: null,
    nextVersion: 40 + BASELINE_DEPLOYS.length,
    nextIncident: 1
  };
}

function faultHits(fault: Fault | null, visit: Visit): boolean {
  return !!fault && DIMENSIONS.every((d) => fault.match[d] === undefined || fault.match[d] === visit[d]);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    const world = env.WORLD.get(env.WORLD.idFromName('global'));

    switch (route) {
      case 'GET /':
        return new Response(DASHBOARD_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      case 'GET /api/config':
        return Response.json({
          users: USERS,
          cities: CITIES,
          scenarios: SCENARIOS.map((s, id) => ({
            id,
            label: s.deploy
              ? `${s.match.city ?? s.match.browser ?? s.match.route ?? 'all'} — ${s.error}`
              : `No bad deploy (${s.match.city ?? 'all'}) — ${s.error}`
          }))
        });
      case 'GET /api/state':
        return Response.json(await world.snapshot());
      case 'POST /api/tick':
        return Response.json(await world.tick());
      case 'POST /api/break': {
        // ?scenario=0..4 pins the fault for rehearsals; default is random.
        const wanted = url.searchParams.get('scenario');
        const result = await world.breakSite(wanted === null || wanted === '' ? -1 : Number(wanted));
        return Response.json(result, { status: 'error' in result ? 409 : 200 });
      }
      case 'POST /api/approve': {
        // ?version=vNN picks a candidate in the review tier; default is the suspect.
        const result = await world.approve(url.searchParams.get('version'));
        return Response.json(result, { status: 'error' in result ? 409 : 200 });
      }
      case 'POST /api/page': {
        const result = await world.page();
        return Response.json(result, { status: 'error' in result ? 409 : 200 });
      }
      case 'POST /api/reset':
        return Response.json(await world.reset());
      default:
        return new Response('Not found', { status: 404 });
    }
  }
};

export class World extends DurableObject<Env> {
  private s: Saved = freshState();
  private events: VisitEvent[] = [];
  private lastFail = new Map<number, number>();
  private lastTick = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<Saved>('state');
      if (!saved) return;
      this.s = saved;
      // An investigation cut short by eviction can't resume (its traffic
      // window was in memory), so drop it and let detection reopen it.
      if (saved.incident?.status === 'investigating') this.s.incident = null;
    });
  }

  private get isLocalExhibit(): boolean {
    return this.env.EXHIBIT_MODE === 'local' || !this.env.AI;
  }

  private save(): void {
    this.ctx.waitUntil(this.ctx.storage.put('state', this.s));
  }

  private get openIncident(): Incident | null {
    const incident = this.s.incident;
    return incident && incident.status !== 'resolved' ? incident : null;
  }

  private say(incident: Incident, agent: string, text: string, model?: string, source?: MessageSource): void {
    incident.messages.push({ agent, text, ts: Date.now(), model, source });
  }

  snapshot() {
    const now = Date.now();
    const recent = this.events.filter((e) => e.ts >= now - WINDOW_MS);
    const local = this.isLocalExhibit;
    return {
      now,
      status: this.openIncident ? 'red' : 'green',
      can_break: !this.s.fault && !this.openIncident,
      deploys: [...this.s.deploys].reverse(),
      incident: this.s.incident,
      // One character per user: '1' if they hit a failure recently.
      users: USERS.map((u) => (now - (this.lastFail.get(u.id) ?? 0) < RED_MS ? '1' : '0')).join(''),
      stats: {
        users: USERS.length,
        visits: recent.length,
        failures: recent.filter((e) => e.error).length
      },
      exhibit: {
        mode: local ? 'local' : 'workers-ai',
        rollback_threshold: ROLLBACK_AT,
        review_threshold: REVIEW_AT,
        threshold_note: THRESHOLD_DISCLOSURE,
        exercised: ['World Durable Object', 'CrowdMind detector', 'Probe replay', 'Evidence policy', 'Approval gate'],
        mocked: local
          ? ['AI investigators (Traffic, Deploy, Code, Coordinator, Reviewer)', 'Synthetic users', 'Simulated deploy rollback & on-call']
          : ['Synthetic users', 'Simulated deploy rollback & on-call']
      }
    };
  }

  /** Every open dashboard calls this once a second; it drives the simulated users. */
  tick() {
    const now = Date.now();
    if (now - this.lastTick >= MIN_TICK_GAP_MS) {
      this.lastTick = now;
      for (let i = 0; i < VISITS_PER_TICK; i++) {
        const user = pick(USERS);
        const visit: Visit = { city: user.city, browser: user.browser, route: weighted(ROUTES, Math.random) };
        let error: string | null = null;
        if (faultHits(this.s.fault, visit) && Math.random() < FAILURE_RATE) error = this.s.fault!.error;
        else if (Math.random() < NOISE_RATE) error = '504 Gateway Timeout';
        this.events.push({ ...visit, ts: now, user: user.id, error });
        if (error) this.lastFail.set(user.id, now);
      }
      this.events = this.events.filter((e) => e.ts >= now - 2 * WINDOW_MS);
      this.detect(now);
    }
    return this.snapshot();
  }

  breakSite(index: number) {
    if (this.s.fault || this.openIncident) {
      return { error: 'The site is already broken. Resolve the incident or reset first.' };
    }
    const scenario = SCENARIOS[index] ?? pick(SCENARIOS);
    const now = Date.now();
    // Ship the bad change next to a harmless one, in random order, so
    // "whatever deployed last" is not a reliable answer. Some outages are
    // not caused by a deploy at all: then both deploys are harmless.
    const pair = scenario.deploy
      ? [
          { template: scenario.deploy, bad: true },
          { template: scenario.decoy ?? pick(DECOYS), bad: false }
        ]
      : DECOYS.slice(0, 2).map((template) => ({ template, bad: false }));
    if (Math.random() < 0.5) pair.reverse();
    const fault = { match: scenario.match, error: scenario.error, mitigation: scenario.mitigation };
    if (!scenario.deploy) this.s.fault = { version: null, ...fault };
    pair.forEach((item, i) => {
      const version = `v${this.s.nextVersion++}`;
      this.s.deploys.push({ version, ts: now - (1 - i) * 4000, ...item.template });
      if (item.bad) this.s.fault = { version, ...fault };
    });
    this.s.incident = null;
    this.events = [];
    this.lastFail.clear();
    this.save();
    return this.snapshot();
  }

  approve(chosen: string | null) {
    const check = validateApproval(this.s.incident, this.s.deploys, chosen);
    if (!check.ok) return { error: check.error };
    const incident = this.s.incident!;
    const { deploy, version } = check;

    deploy.rolled_back = true;
    this.say(
      incident,
      'Human',
      `Approved simulated rollback of ${version} (no real infrastructure touched).`,
      undefined,
      'simulated'
    );
    if (this.s.fault?.version === version) this.s.fault = null;

    if (!this.verifyFix(incident)) {
      const next = nextEliminationState(incident, this.s.deploys, version);
      incident.confidence = undefined;
      incident.evidence = undefined;
      incident.suspect_version = next.nextSuspect;
      incident.tier = next.nextTier;
      this.say(incident, 'Policy', next.message, undefined, 'exercised');
    }
    this.save();
    return this.snapshot();
  }

  /** Escalation path: hand the incident to the on-call engineer, who is simulated here. */
  page() {
    const incident = this.s.incident;
    if (!incident || incident.status !== 'awaiting_approval') return { error: 'Nothing to escalate.' };
    this.say(incident, 'Human', 'Paged the on-call engineer.', undefined, 'simulated');
    const fault = this.s.fault;
    const culprit = this.s.deploys.find((d) => d.version === fault?.version);
    if (culprit) culprit.rolled_back = true;
    this.say(
      incident,
      'On-call',
      culprit
        ? `Traced the failure to ${culprit.version} (${culprit.summary}) by hand and simulated rollback.`
        : fault?.mitigation ?? 'Investigated and mitigated the failure by hand (simulated).',
      undefined,
      'simulated'
    );
    this.s.fault = null;
    this.verifyFix(incident);
    this.save();
    return this.snapshot();
  }

  /** Re-runs the probe after a fix attempt and closes the incident if it passes. */
  private verifyFix(incident: Incident): boolean {
    const retry = this.probe(incident.signature);
    if (retry.failed) {
      this.say(incident, 'Probe', `Retried ${retry.label}: still failing with ${retry.error}.`, undefined, 'exercised');
      return false;
    }
    incident.status = 'resolved';
    incident.resolved_ts = Date.now();
    const seconds = Math.round((incident.resolved_ts - incident.opened_ts) / 1000);
    this.say(
      incident,
      'Probe',
      `Retried ${retry.label}: ${PROBE_ATTEMPTS}/${PROBE_ATTEMPTS} succeeded. Incident resolved ${seconds}s after detection (simulated environment).`,
      undefined,
      'exercised'
    );
    this.events = [];
    this.lastFail.clear();
    return true;
  }

  reset() {
    this.s = freshState();
    this.events = [];
    this.lastFail.clear();
    this.save();
    return this.snapshot();
  }

  private breakdown(now: number): Breakdown {
    const recent = this.events.filter((e) => e.ts >= now - WINDOW_MS);
    const failures = recent.filter((e) => e.error);
    const count = (key: Dimension): Count[] => {
      const rows = new Map<string, Count>();
      for (const e of recent) {
        const row = rows.get(e[key]) ?? { value: e[key], visits: 0, failures: 0 };
        row.visits++;
        if (e.error) row.failures++;
        rows.set(e[key], row);
      }
      return [...rows.values()].sort((a, b) => b.failures - a.failures);
    };
    const errors = new Map<string, number>();
    for (const e of failures) errors.set(e.error!, (errors.get(e.error!) ?? 0) + 1);
    return {
      windowSeconds: WINDOW_MS / 1000,
      totalVisits: recent.length,
      totalFailures: failures.length,
      reporters: new Set(failures.map((e) => e.user)).size,
      firstFailureTs: failures[0]?.ts ?? now,
      byCity: count('city'),
      byBrowser: count('browser'),
      byRoute: count('route'),
      errors: [...errors].map(([error, n]) => ({ error, count: n })).sort((a, b) => b.count - a.count)
    };
  }

  /** Opens an incident when enough users report failures. No AI involved. */
  private detect(now: number): void {
    if (this.openIncident) return;
    const b = this.breakdown(now);
    if (b.totalFailures < MIN_FAILURES) return;

    const signature = detectSignature(b);
    const error = b.errors[0].error;
    const where = [signature.route, signature.city, signature.browser].filter(Boolean).join(' · ') || 'all users';
    const incident: Incident = {
      id: this.s.nextIncident++,
      opened_ts: now,
      status: 'investigating',
      headline: `${where} — ${error}`,
      signature,
      error,
      messages: [],
      pending: ['Traffic', 'Deploy', 'Code'],
      reproduced: false
    };
    this.s.incident = incident;
    this.say(
      incident,
      'CrowdMind',
      `${b.reporters} user agents independently reported the same failure within ${b.windowSeconds}s: ${describeSignature(signature)}. Opening an incident.`,
      undefined,
      'exercised'
    );
    const probe = this.probe(signature);
    incident.reproduced = probe.failed;
    this.say(
      incident,
      'Probe',
      probe.failed
        ? `Reproduced. ${probe.label}: ${PROBE_ATTEMPTS}/${PROBE_ATTEMPTS} attempts failed with ${probe.error}.`
        : `Could not reproduce with ${probe.label}. The failure may be intermittent.`,
      undefined,
      'exercised'
    );
    this.save();
    this.ctx.waitUntil(this.investigate(incident.id, b));
  }

  /** Replays the failing request shape against the site. Deterministic, no AI. */
  private probe(signature: Signature) {
    const visit: Visit = {
      city: signature.city ?? 'London',
      browser: signature.browser ?? 'Chrome',
      route: signature.route ?? '/home'
    };
    const failed = faultHits(this.s.fault, visit);
    return {
      failed,
      error: failed ? this.s.fault!.error : null,
      label: `a ${visit.browser} user in ${visit.city} requesting ${visit.route}`
    };
  }

  private async investigate(id: number, b: Breakdown): Promise<void> {
    const current = () => (this.s.incident?.id === id ? this.s.incident : null);
    const started = current();
    if (!started) return;

    const local = this.isLocalExhibit;
    const ai = this.env.AI;
    const source: MessageSource = local ? 'mocked' : 'exercised';
    const deploys = this.s.deploys.map((d) => ({ ...d }));
    const pattern = `${describeSignature(started.signature)}. Error: ${started.error}`;
    const findings: Record<string, string> = {};

    const run = async (agent: string, job: Promise<Finding>) => {
      let text: string;
      let model: string | undefined;
      try {
        const finding = await job;
        text = finding.text || 'No finding.';
        model = finding.model;
      } catch (err) {
        text = `Unavailable (${err instanceof Error ? err.message : 'error'}).`;
      }
      findings[agent] = text;
      const incident = current();
      if (!incident) return;
      this.say(incident, agent, text, model, source);
      incident.pending = incident.pending.filter((name) => name !== agent);
      this.save();
    };

    await Promise.all([
      run('Traffic', local ? Promise.resolve(localTrafficAgent(b)) : trafficAgent(ai, b)),
      run('Deploy', local ? Promise.resolve(localDeployAgent(deploys, b)) : deployAgent(ai, deploys, b)),
      run('Code', local ? Promise.resolve(localCodeAgent(deploys, pattern)) : codeAgent(ai, deploys, pattern))
    ]);

    let incident = current();
    if (!incident) return;
    incident.pending = ['Coordinator'];

    const live = deploys.filter((d) => !d.rolled_back);
    const codeNamed = extractCodeNamed(findings.Code, live.map((d) => d.version));
    let suspect: Deploy | undefined;
    try {
      const verdict = local
        ? localCoordinator(deploys, pattern, findings)
        : await coordinator(ai, deploys, pattern, findings);
      suspect = live.find((d) => d.version === verdict.suspect_version);
      if (!suspect && verdict.suspect_version !== 'none') throw new Error('unknown version');
      incident = current();
      if (!incident) return;
      this.say(incident, 'Coordinator', `${verdict.probable_cause} ${verdict.recommendation}`, verdict.model, source);
    } catch {
      suspect = live.find((d) => d.version === codeNamed[0]);
      incident = current();
      if (!incident) return;
      this.say(
        incident,
        'Coordinator',
        `Coordinator model unavailable. Falling back to the Code agent's finding: ${suspect?.version ?? 'no suspect'}.`,
        undefined,
        'exercised'
      );
    }

    // Independent check: rate every recent deploy, not just the suspect, so
    // the score reflects whether the suspect stands out.
    const recentDeploys = live.filter((d) => d.ts >= b.firstFailureTs - RECENT_DEPLOY_MS);
    const rank = { yes: 2, partly: 1, no: 0 };
    let own = -1;
    let rival = 0;
    if (suspect) {
      incident.pending = ['Reviewer'];
      this.save();
      const reviews = await Promise.all(
        recentDeploys.map((d) =>
          (local ? Promise.resolve(localReviewerAgent(d, pattern)) : reviewerAgent(ai, d, pattern))
            .then((r) => ({ version: d.version, ...r }))
            // An unavailable review must not raise confidence: count it against the suspect.
            .catch(() => ({
              version: d.version,
              verdict: d.version === suspect!.version ? ('no' as const) : ('yes' as const),
              text: 'Unavailable.',
              model: undefined
            }))
        )
      );
      incident = current();
      if (!incident) return;
      for (const r of reviews) {
        if (r.version === suspect.version) own = rank[r.verdict];
        else rival = Math.max(rival, rank[r.verdict]);
      }
      if (own < 0) own = 0;
      this.say(
        incident,
        'Reviewer',
        reviews.map((r) => `${r.version}: ${r.text.replace(/\s+/g, ' ')}`).join(' | '),
        reviews.find((r) => r.model)?.model,
        source
      );
    }

    const scored = scoreEvidence({
      reproduced: incident.reproduced,
      signature: incident.signature,
      reporters: b.reporters,
      firstFailureTs: b.firstFailureTs,
      suspect,
      codeNamed,
      own,
      rival
    });
    const candidates = recentDeploys.map((d) => d.version);

    incident.pending = [];
    incident.suspect_version = suspect?.version;
    incident.confidence = scored.confidence;
    incident.evidence = scored.evidence;
    incident.tier = scored.tier;
    incident.rollback_ineligible_reason = scored.ineligibleReason;
    incident.candidates = candidates;
    incident.status = 'awaiting_approval';
    this.say(
      incident,
      'Policy',
      formatPolicySummary(scored.tier, scored.percent, suspect?.version, candidates, scored.ineligibleReason),
      undefined,
      'exercised'
    );
    this.save();
  }
}
