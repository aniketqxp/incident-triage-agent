// Reproducible generator for the independent static Incident Room replay.
// Imports the actual pure policy, scenario definitions, and local deterministic
// investigator mocks from ../src/ — zero network, zero AI, zero runtime changes.
//
// Usage:
//   node --experimental-strip-types exhibit-final/build-replay.mjs

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  WINDOW_MS,
  PROBE_ATTEMPTS,
  ROLLBACK_AT,
  REVIEW_AT,
  RECENT_DEPLOY_MS,
  THRESHOLD_DISCLOSURE,
  describeSignature,
  detectSignature,
  extractCodeNamed,
  scoreEvidence,
  validateApproval,
  formatPolicySummary
} from '../src/policy.ts';
import {
  localTrafficAgent,
  localDeployAgent,
  localCodeAgent,
  localCoordinator,
  localReviewerAgent
} from '../src/local-agents.ts';
import {
  CITIES,
  BROWSERS,
  ROUTES,
  BASELINE_DEPLOYS,
  DECOYS,
  SCENARIOS
} from '../src/scenarios.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_COMMIT = 'd136786f2274dd56e11da7f5d8f8a9dc7a541c07';
const PRIOR_POLICY_COMMIT = 'f9ae4dde89545db25ba014d14ec34b0da5f74a83';
const SOURCE_INPUTS = ['../src/policy.ts', '../src/local-agents.ts', '../src/scenarios.ts'];
const ANCHOR_TS = Date.UTC(2026, 11, 29, 23, 0, 0); // Fixed deterministic epoch for replay reproducibility

// Exact seeded PRNG from src/index.ts so user dots match the original dashboard.
function seededRandom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weighted(items, random) {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = random() * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll < 0) return item.name;
  }
  return items[items.length - 1].name;
}

function buildUsers() {
  const random = seededRandom(5);
  const users = [];
  for (const city of CITIES) {
    for (let i = 0; i < city.users; i++) {
      users.push({
        id: users.length,
        city: city.name,
        browser: weighted(BROWSERS, random),
        lat: Number((city.lat + (random() - 0.5) * 2.4).toFixed(3)),
        lng: Number((city.lng + (random() - 0.5) * 3.2).toFixed(3))
      });
    }
  }
  return users;
}

const USERS = buildUsers();

function buildBaselineDeploys() {
  return BASELINE_DEPLOYS.map((d, i) => ({
    version: `v${40 + i}`,
    ts: ANCHOR_TS - d.minutesAgo * 60_000,
    author: d.author,
    summary: d.summary,
    diff: d.diff
  }));
}

const DIMENSIONS = ['city', 'browser', 'route'];

function probeMatches(fault, signature) {
  const visit = {
    city: signature.city ?? 'London',
    browser: signature.browser ?? 'Chrome',
    route: signature.route ?? '/home'
  };
  const failed = DIMENSIONS.every((d) => fault.match[d] === undefined || fault.match[d] === visit[d]);
  return {
    failed,
    error: failed ? fault.error : null,
    label: `a ${visit.browser} user in ${visit.city} requesting ${visit.route}`
  };
}

const SCENARIO_CONFIGS = [
  {
    id: 0,
    title: 'Toronto /checkout — 502 Bad Gateway',
    reporters: 6,
    totalFailures: 12,
    totalVisits: 120,
    note: 'Clear single bad deploy (pay-gw-pool-c). Preserves 98-point rollback tier and simulated 5/5 probe.'
  },
  {
    id: 1,
    title: 'Safari /login — ERR_TOO_MANY_REDIRECTS',
    reporters: 10,
    totalFailures: 14,
    totalVisits: 120,
    note: 'Browser-specific cookie regression (SameSite=Strict, Partitioned). Reaches rollback tier.'
  },
  {
    id: 2,
    title: '/search — 500 index_not_found_exception',
    reporters: 10,
    totalFailures: 14,
    totalVisits: 120,
    note: 'Route-specific index cutover before reindex (products_v8). Reaches rollback tier.'
  },
  {
    id: 3,
    title: '/checkout — 500 Internal Server Error (ambiguous)',
    reporters: 10,
    totalFailures: 14,
    totalVisits: 120,
    note: 'Two recent checkout deploys, neither diff shows the bug. One-click rollback refused (review tier).'
  },
  {
    id: 4,
    title: 'Sydney — 523 Origin Unreachable (no bad deploy)',
    reporters: 5,
    totalFailures: 11,
    totalVisits: 120,
    note: 'External edge PoP outage with two harmless deploys. Preserves 26-point refusal (escalate tier).'
  }
];

function buildScenarioReplay(cfg) {
  const scenario = SCENARIOS[cfg.id];
  const baseline = buildBaselineDeploys();
  const pair = scenario.deploy
    ? [
        { template: scenario.deploy, bad: true },
        { template: scenario.decoy ?? DECOYS[0], bad: false }
      ]
    : DECOYS.slice(0, 2).map((template) => ({ template, bad: false }));

  const shipped = pair.map((item, i) => ({
    version: `v${42 + i}`,
    ts: ANCHOR_TS - (2 - i) * 4000,
    author: item.template.author,
    summary: item.template.summary,
    diff: item.template.diff
  }));
  const deploys = [...baseline, ...shipped];
  const fault = {
    version: scenario.deploy ? 'v42' : null,
    match: scenario.match,
    error: scenario.error,
    mitigation: scenario.mitigation
  };

  const b = {
    windowSeconds: WINDOW_MS / 1000,
    totalVisits: cfg.totalVisits,
    totalFailures: cfg.totalFailures,
    reporters: cfg.reporters,
    firstFailureTs: ANCHOR_TS,
    byCity: scenario.match.city
      ? [
          { value: scenario.match.city, visits: 20, failures: cfg.totalFailures },
          { value: 'London', visits: cfg.totalVisits - 20, failures: 0 }
        ]
      : [
          { value: 'London', visits: 40, failures: Math.ceil(cfg.totalFailures / 3) },
          { value: 'Toronto', visits: 40, failures: Math.floor(cfg.totalFailures / 3) },
          { value: 'Tokyo', visits: cfg.totalVisits - 80, failures: cfg.totalFailures - Math.ceil(cfg.totalFailures / 3) - Math.floor(cfg.totalFailures / 3) }
        ],
    byBrowser: scenario.match.browser
      ? [
          { value: scenario.match.browser, visits: 24, failures: cfg.totalFailures },
          { value: 'Chrome', visits: cfg.totalVisits - 24, failures: 0 }
        ]
      : [
          { value: 'Chrome', visits: 60, failures: Math.ceil(cfg.totalFailures / 2) },
          { value: 'Safari', visits: cfg.totalVisits - 60, failures: Math.floor(cfg.totalFailures / 2) }
        ],
    byRoute: scenario.match.route
      ? [
          { value: scenario.match.route, visits: 30, failures: cfg.totalFailures },
          { value: '/home', visits: cfg.totalVisits - 30, failures: 0 }
        ]
      : [
          { value: '/home', visits: 40, failures: Math.ceil(cfg.totalFailures / 3) },
          { value: '/search', visits: 40, failures: Math.floor(cfg.totalFailures / 3) },
          { value: '/login', visits: cfg.totalVisits - 80, failures: cfg.totalFailures - Math.ceil(cfg.totalFailures / 3) - Math.floor(cfg.totalFailures / 3) }
        ],
    errors: [{ error: scenario.error, count: cfg.totalFailures }]
  };

  const signature = detectSignature(b);
  const where = [signature.route, signature.city, signature.browser].filter(Boolean).join(' · ') || 'all users';
  const pattern = `${describeSignature(signature)}. Error: ${scenario.error}`;
  const probe = probeMatches(fault, signature);

  const traffic = localTrafficAgent(b);
  const deploy = localDeployAgent(deploys, b);
  const code = localCodeAgent(deploys, pattern);
  const verdict = localCoordinator(deploys, pattern, {
    Traffic: traffic.text,
    Deploy: deploy.text,
    Code: code.text
  });

  const live = deploys.filter((d) => !d.rolled_back);
  const codeNamed = extractCodeNamed(code.text, live.map((d) => d.version));
  const suspect = live.find((d) => d.version === verdict.suspect_version);
  const recentDeploys = live.filter((d) => d.ts >= b.firstFailureTs - RECENT_DEPLOY_MS);
  const rank = { yes: 2, partly: 1, no: 0 };
  let own = -1;
  let rival = 0;
  let reviewerText = null;
  let reviewerModel;
  if (suspect) {
    const reviews = recentDeploys.map((d) => ({ version: d.version, ...localReviewerAgent(d, pattern) }));
    for (const r of reviews) {
      if (r.version === suspect.version) own = rank[r.verdict];
      else rival = Math.max(rival, rank[r.verdict]);
    }
    if (own < 0) own = 0;
    reviewerText = reviews.map((r) => `${r.version}: ${r.text.replace(/\s+/g, ' ')}`).join(' | ');
    reviewerModel = reviews.find((r) => r.model)?.model;
  }

  const scored = scoreEvidence({
    reproduced: probe.failed,
    signature,
    reporters: b.reporters,
    firstFailureTs: b.firstFailureTs,
    suspect,
    codeNamed,
    own,
    rival
  });

  const candidates = recentDeploys.map((d) => d.version);
  const messages = [
    {
      agent: 'CrowdMind',
      text: `${b.reporters} user agents independently reported the same failure within ${b.windowSeconds}s: ${describeSignature(signature)}. Opening an incident.`,
      ts: ANCHOR_TS,
      source: 'simulated'
    },
    {
      agent: 'Probe',
      text: probe.failed
        ? `Synthetic match repeated ${PROBE_ATTEMPTS} times: ${probe.label}; ${PROBE_ATTEMPTS}/${PROBE_ATTEMPTS} attempts fail with ${probe.error}.`
        : `Could not reproduce with ${probe.label}. The failure may be intermittent.`,
      ts: ANCHOR_TS + 1000,
      source: 'simulated'
    },
    {
      agent: 'Traffic',
      text: traffic.text,
      ts: ANCHOR_TS + 2000,
      model: traffic.model,
      source: 'mocked'
    },
    {
      agent: 'Deploy',
      text: deploy.text,
      ts: ANCHOR_TS + 2400,
      model: deploy.model,
      source: 'mocked'
    },
    {
      agent: 'Code',
      text: code.text,
      ts: ANCHOR_TS + 2800,
      model: code.model,
      source: 'mocked'
    },
    {
      agent: 'Coordinator',
      text: `${verdict.probable_cause} ${verdict.recommendation}`,
      ts: ANCHOR_TS + 4000,
      model: verdict.model,
      source: 'mocked'
    }
  ];

  if (reviewerText) {
    messages.push({
      agent: 'Reviewer',
      text: reviewerText,
      ts: ANCHOR_TS + 5200,
      model: reviewerModel,
      source: 'mocked'
    });
  }

  messages.push({
    agent: 'Policy',
    text: formatPolicySummary(scored.tier, scored.percent, suspect?.version, candidates, scored.ineligibleReason),
    ts: ANCHOR_TS + 6000,
    source: 'exercised'
  });

  const incident = {
    id: cfg.id + 1,
    opened_ts: ANCHOR_TS,
    status: 'awaiting_approval',
    headline: `${where} — ${scenario.error}`,
    signature,
    error: scenario.error,
    messages,
    pending: [],
    reproduced: probe.failed,
    suspect_version: suspect?.version,
    confidence: scored.confidence,
    evidence: scored.evidence,
    tier: scored.tier,
    candidates,
    rollback_ineligible_reason: scored.ineligibleReason
  };

  // Pre-verify approval gate outcome via actual src/policy.ts
  const approvalCheck = validateApproval(incident, deploys, suspect?.version ?? null);

  return {
    id: cfg.id,
    title: cfg.title,
    label: scenario.deploy
      ? `${scenario.match.city ?? scenario.match.browser ?? scenario.match.route ?? 'all'} — ${scenario.error}`
      : `No bad deploy (${scenario.match.city ?? 'all'}) — ${scenario.error}`,
    note: cfg.note,
    fault,
    stats: {
      users: USERS.length,
      visits: b.totalVisits,
      failures: b.totalFailures,
      reporters: b.reporters
    },
    probeLabel: probe.label,
    deploys: [...deploys].reverse(),
    incident,
    scorePercent: scored.percent,
    tier: scored.tier,
    approvalGatePermitted: approvalCheck.ok,
    approvalGateMessage: approvalCheck.ok ? `Permitted for candidate ${approvalCheck.version}` : approvalCheck.error
  };
}

function buildBoundaryCases() {
  const suspect = {
    version: 'v43',
    ts: ANCHOR_TS - 60_000,
    author: 'priya',
    summary: 'Payments routing',
    diff: 'pay-gw-pool-c'
  };
  const cases = [
    {
      label: '49 pts -> escalate (refuse rollback)',
      input: { reproduced: true, signature: { route: '/checkout' }, reporters: 5, firstFailureTs: ANCHOR_TS, suspect, codeNamed: ['v42', 'v43'], own: 0, rival: 1 }
    },
    {
      label: '50 pts -> review (human choice)',
      input: { reproduced: true, signature: {}, reporters: 4, firstFailureTs: ANCHOR_TS, suspect, codeNamed: ['v43'], own: 0, rival: 0 }
    },
    {
      label: '84 pts -> review (refuse one-click)',
      input: { reproduced: true, signature: { route: '/checkout' }, reporters: 5, firstFailureTs: ANCHOR_TS, suspect, codeNamed: ['v43'], own: 2, rival: 1 }
    },
    {
      label: '85 pts -> review (failed reproduction guard)',
      input: { reproduced: false, signature: { route: '/checkout' }, reporters: 4, firstFailureTs: ANCHOR_TS, suspect, codeNamed: ['v43'], own: 2, rival: 0 }
    },
    {
      label: '85 pts -> rollback (reproduced and eligible)',
      input: { reproduced: true, signature: {}, reporters: 4, firstFailureTs: ANCHOR_TS, suspect, codeNamed: ['v43'], own: 2, rival: 0 }
    }
  ];
  return cases.map((c) => {
    const res = scoreEvidence(c.input);
    return {
      label: c.label,
      percent: res.percent,
      tier: res.tier,
      evidence: res.evidence,
      ineligibleReason: res.ineligibleReason,
      rollbackEligible: res.rollbackEligible
    };
  });
}

const data = {
  schemaVersion: '1.0.0',
  generatedFromCommit: BASE_COMMIT,
  priorPolicyCommit: PRIOR_POLICY_COMMIT,
  sourceFiles: SOURCE_INPUTS.map((rel) => {
    const abs = path.resolve(__dirname, rel);
    const buf = fs.readFileSync(abs);
    return {
      file: rel.replace(/^\.\.\//, ''),
      bytes: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex')
    };
  }),
  mode: 'static-replay',
  anchorTs: ANCHOR_TS,
  thresholds: {
    rollbackAt: ROLLBACK_AT,
    reviewAt: REVIEW_AT,
    probeAttempts: PROBE_ATTEMPTS,
    windowSeconds: WINDOW_MS / 1000,
    disclosure: THRESHOLD_DISCLOSURE
  },
  provenance: {
    priorExercisedRuntime: {
      commit: 'c6eeebd0de8d495c323cb20c18488fb2dece0c53',
      label: 'Prior exercised local Durable Object',
      description: 'The prior exhibit README reports a local Durable Object exercise at c6eeebd; that historical run was not repeated for this static package.'
    },
    currentStaticReplay: {
      label: 'Current static replay (browser-only)',
      description: 'Recorded deterministic outcomes produced from src/policy.ts, src/local-agents.ts, and src/scenarios.ts. No Worker runtime, no Durable Object, no network calls, no external AI, no real system actions.'
    }
  },
  cities: CITIES,
  routes: ROUTES,
  users: USERS,
  baselineDeploys: buildBaselineDeploys().reverse(),
  boundaryCases: buildBoundaryCases(),
  guardCases: (() => {
    const suspect = { version: 'v42', ts: ANCHOR_TS - 1000, author: 'fixture', summary: 'fixture', diff: 'fixture' };
    const base = { reproduced: true, signature: { route: '/checkout' }, reporters: 8, firstFailureTs: ANCHOR_TS, suspect, codeNamed: ['v42'], own: 2, rival: 0 };
    const text = 'v42 is not responsible; v43 caused the issue.';
    const codeNamed = extractCodeNamed(text, ['v42', 'v43']);
    return [
      ['Negative reporters', { ...base, reporters: -5 }],
      ['Invalid reporters (NaN)', { ...base, reporters: NaN }],
      ['Invalid failure timestamp', { ...base, firstFailureTs: Infinity }],
      ['Invalid deploy timestamp', { ...base, suspect: { ...suspect, ts: NaN } }],
      ['Failed reproduction', { ...base, reproduced: false }],
      ['Negated code attribution', { ...base, codeNamed }, text]
    ].map(([label, input, attributionText]) => {
      const result = scoreEvidence(input);
      const incident = { status: 'awaiting_approval', reproduced: input.reproduced, tier: result.tier, confidence: result.confidence, suspect_version: 'v42', candidates: ['v42'], rollback_ineligible_reason: result.ineligibleReason };
      const approval = validateApproval(incident, [suspect], 'v42');
      return { label, percent: result.percent, tier: result.tier, evidence: result.evidence, rollbackEligible: result.rollbackEligible, ineligibleReason: result.ineligibleReason ?? null, approval, ...(attributionText ? { attributionText, codeNamed } : {}) };
    });
  })(),
  scenarios: SCENARIO_CONFIGS.map(buildScenarioReplay)
};

const replayJsPath = path.join(__dirname, 'replay-data.js');
const replayJsContent =
  '// Generated by exhibit-final/build-replay.mjs from ../src/{policy,local-agents,scenarios}.ts\n' +
  '// Explicitly labeled recorded deterministic outcomes for browser-only static replay.\n' +
  'window.INCIDENT_REPLAY_DATA = ' +
  JSON.stringify(data, null, 2) +
  ';\n';
fs.writeFileSync(replayJsPath, replayJsContent, 'utf8');

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    file: path.relative(__dirname, filePath).replace(/\\/g, '/'),
    bytes: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex')
  };
}

// Sanity check critical invariants right during generation
const s0 = data.scenarios[0];
const s4 = data.scenarios[4];
if (s0.scorePercent !== 98 || s0.tier !== 'rollback') {
  throw new Error(`Expected Scenario 0 to be 98/rollback, got ${s0.scorePercent}/${s0.tier}`);
}
if (s4.scorePercent !== 26 || s4.tier !== 'escalate' || s4.approvalGatePermitted !== false) {
  throw new Error(`Expected Scenario 4 to be 26/escalate/refused, got ${s4.scorePercent}/${s4.tier}/${s4.approvalGatePermitted}`);
}

const bMap = data.boundaryCases.map((b) => `${b.percent}:${b.tier}`).join(', ');
console.log(JSON.stringify({
  ok: true,
  output: path.relative(process.cwd(), replayJsPath).replace(/\\/g, '/'),
  sha256: sha256File(replayJsPath).sha256,
  scenarios: data.scenarios.map((s) => ({ id: s.id, percent: s.scorePercent, tier: s.tier, approvalPermitted: s.approvalGatePermitted })),
  boundaries: bMap
}, null, 2));
