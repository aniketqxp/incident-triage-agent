// Generates a manifest for the listed package files (excluding itself).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_COMMIT = 'd136786f2274dd56e11da7f5d8f8a9dc7a541c07';

const replaySrc = fs.readFileSync(path.join(__dirname, 'replay-data.js'), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(replaySrc, sandbox);
const data = sandbox.window.INCIDENT_REPLAY_DATA;

const fileList = [
  'index.html',
  'styles.css',
  'app.js',
  'replay-data.js',
  'build-replay.mjs',
  'generate-manifest.mjs',
  'replay.test.mjs',
  'README.md',
  'RELEASE.md',
  'browser-check.mjs',
  'desktop.png',
  'mobile.png'
];

const files = fileList.map((name) => {
  const full = path.join(__dirname, name);
  const buf = fs.readFileSync(full);
  return {
    file: name,
    bytes: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex')
  };
});

const manifest = {
  manifestVersion: '1.0.0',
  exhibit: 'incident-triage-static-replay',
  baseCommit: BASE_COMMIT,
  baseCommitRef: 'd136786',
  priorPolicyCommit: data.priorPolicyCommit,
  sourceFiles: data.sourceFiles,
  mode: 'static-replay',
  hostingReady: true,
  previewEntry: 'exhibit-final/index.html',
  constraints: {
    originalRuntimeUnchanged: false,
    sourcePolicyHardened: true,
    codeReviewerUnchanged: true,
    externalNetworkRequests: 0,
    externalAI: false,
    secretsIncluded: false,
    newDependencies: 0,
    realSystemActions: false,
    policyBypass: false,
    deployedOrPushed: false
  },
  provenance: data.provenance,
  thresholds: data.thresholds,
  boundaries: data.boundaryCases.map((b) => ({
    label: b.label,
    percent: b.percent,
    tier: b.tier
  })),
  scenarios: data.scenarios.map((s) => ({
    id: s.id,
    title: s.title,
    scorePercent: s.scorePercent,
    tier: s.tier,
    suspectVersion: s.incident.suspect_version ?? null,
    approvalGatePermitted: s.approvalGatePermitted,
    approvalGateMessage: s.approvalGateMessage,
    reporters: s.stats.reporters,
    failures: s.stats.failures,
    visits: s.stats.visits
  })),
  files
};

const outPath = path.join(__dirname, 'manifest.json');
fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ ok: true, manifest: outPath, fileCount: files.length }, null, 2));
