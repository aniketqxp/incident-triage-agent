# Incident Triage Agent (Incident Room)

A Cloudflare Workers + Durable Objects incident triage demo that ingests **synthetic** user-traffic alerts, isolates a failure signature, runs investigator roles (`Traffic`, `Deploy`, `Code`, `Coordinator`, `Reviewer`), scores evidence with deterministic policy code, and gates simulated remediation behind human approval.

**Recorded static exhibit (owner-approved):** [https://incident-triage.aniketshinde.dev](https://incident-triage.aniketshinde.dev)

> **Not a production system.** All traffic, deploys, outages, alerts, rollbacks, and on-call actions in this repository are authored and synthetic. Default config (`wrangler.json`) sets `EXHIBIT_MODE: "local"` with no `AI` binding, so investigators run as deterministic local mocks (`src/local-agents.ts`) with zero external API calls. The `85`-point rollback and `50`-point review thresholds are **hand-weighted policy heuristics, not calibrated statistical accuracy**. No live production usage, accuracy benchmarks, or stored user data exist in this repository.

![Recorded static replay desktop view showing Scenario 0 (Toronto /checkout 502 Bad Gateway) at 98/100 rollback tier, inline SVG map of 110 synthetic users, policy boundaries, guard fixtures, and provenance panel](exhibit-final/desktop.png)

*Capture: [`exhibit-final/desktop.png`](exhibit-final/desktop.png) regenerated from current [`src/policy.ts`](src/policy.ts), [`src/local-agents.ts`](src/local-agents.ts), and [`src/scenarios.ts`](src/scenarios.ts) via `exhibit-final/build-replay.mjs` and `exhibit-final/browser-check.mjs` (zero external network requests). Policy Guard Fixtures now reflect the fail-closed negative-reporter guard (`90% / escalate`, approval refused). Note: the hosted exhibit URL above reflects the previously published snapshot until updated after review.*

---

## Authored / Synthetic Replay vs. Live Worker Runtime

| Layer | Live Worker (`wrangler dev` / `src/index.ts`) | Static Replay (`exhibit-final/` & hosted exhibit) |
| --- | --- | --- |
| Runtime | Cloudflare Worker + SQLite-backed `World` Durable Object | Browser-only static HTML/CSS/JS (zero network calls) |
| Traffic & Alerts | In-memory synthetic simulation (`POST /api/tick`, `110` seeded users) | Pre-recorded synthetic counts in `exhibit-final/replay-data.js` |
| Detection & Probe | Executed in `World` DO using `src/policy.ts` | Signature from `src/policy.ts`; deterministic synthetic probe match repeated `5` times |
| Investigators | `src/local-agents.ts` mocks by default (`EXHIBIT_MODE="local"` or no `AI` binding); `src/agents.ts` Workers AI routes only if `AI` binding is attached and mode is not `"local"` | Recorded outputs from `src/local-agents.ts` |
| Policy & Approval Gate | Executed in `World` DO via `src/policy.ts` | Generated via `src/policy.ts`; mirrored in `exhibit-final/app.js` |
| Actions (Rollback / Page) | Simulated in DO state; no real infrastructure touched | Simulated in browser memory; no real infrastructure touched |

---

## Incident Alert Input

All incident input is synthetic and defined in [`src/scenarios.ts`](src/scenarios.ts) and [`src/index.ts`](src/index.ts):

- **Population:** `110` seeded synthetic users distributed across `11` cities (`Toronto`, `New York`, `San Francisco`, `Sao Paulo`, `London`, `Frankfurt`, `Lagos`, `Mumbai`, `Singapore`, `Tokyo`, `Sydney`).
- **Traffic dimensions:** `browser` (`Chrome`, `Safari`, `Firefox`, `Edge`) and `route` (`/home`, `/search`, `/login`, `/checkout`), plus `city`.
- **Visit generation:** `POST /api/tick` simulates `16` visits per tick (minimum `600 ms` gap between ticks). When a fault is injected, matching visits fail at `FAILURE_RATE = 0.92`; unrelated visits experience background noise at `NOISE_RATE = 0.001` (`504 Gateway Timeout`).
- **Fault injection:** `POST /api/break` (optional `?scenario=0..4`) ships the scenario's bad deploy alongside a harmless decoy in random order (so "most recent deploy" is not reliable). Scenario 4 ships two harmless decoys with no bad deploy. The injected fault object never leaves the `World` Durable Object.
- **Detection trigger:** Over a rolling `60 s` window (`WINDOW_MS = 60_000`), an incident opens automatically when `totalFailures >= 10` (`MIN_FAILURES = 10`).

---

## Severity, Likely-Cause, and Next-Action Flow

```mermaid
flowchart TD
    A["Synthetic traffic & fault injection<br/>(POST /api/tick, POST /api/break)"] --> B["CrowdMind detector (src/policy.ts)<br/>10+ failures in 60s window"]
    B --> C["Isolate signature<br/>(>=75% share & >=2x traffic share)"]
    C --> D["Deterministic replay probe<br/>(5 attempts)"]
    D --> E["Parallel investigators:<br/>Traffic · Deploy · Code"]
    E --> F["Coordinator<br/>(probable_cause, suspect_version, recommendation)"]
    F --> G{"Suspect deploy<br/>identified?"}
    G -- Yes --> H["Independent Reviewer<br/>rates every recent live deploy (yes / partly / no)"]
    G -- No --> I["Deterministic evidence scorer<br/>(scoreEvidence, 0-100 hand-weighted)"]
    H --> I
    I --> J{"Tier & guards"}
    J -- "rollback (>=85, reproduced, valid)" --> K["Human approval gate<br/>(POST /api/approve)"]
    J -- "review (50-84, or >=85 no repro)" --> L["Human picks candidate<br/>or pages on-call"]
    J -- "escalate (<50, no suspect, or malformed)" --> M["Rollback refused;<br/>page simulated on-call (POST /api/page)"]
    K --> N["Verify probe (5 attempts)"]
    L --> N
    M --> N
    N -- Pass --> O["Resolved (simulated)"]
    N -- Fail --> P["Elimination policy<br/>(nextEliminationState)"]
```

### Evidence Scoring Policy ([`src/policy.ts`](src/policy.ts))

Scores are computed deterministically in code (not self-reported by a model). Maximum total is **100 points**:

| Criterion | Points |
| --- | --- |
| Probe reproduced the failure (`5/5` synthetic replay) | `0` or `10` |
| Failure isolated to a `route`, `city`, or `browser` | `0` or `10` |
| Independent user reports (`Math.round(10 * min(1, reporters / 8))`) | `0–10` |
| Suspect deployed within `10 min` before first failure (and `<= 5 s` after) | `0` or `15` |
| Code agent named only the suspect (`20`), or among several (`8`); negated mentions excluded | `0`, `8`, or `20` |
| Reviewer verdict on suspect (`yes`: `15`, `partly`: `8`, `no`/unavailable: `0`) | `0`, `8`, or `15` |
| Reviewer comparison vs. rival recent deploys (`rival === 0`: `20`, `own > rival`: `8`) | `0`, `8`, or `20` |

**Fail-closed guards:**
- Failed reproduction (`reproduced === false`) marks rollback ineligible and caps `rollback` tier down to `review`.
- Malformed critical evidence (`NaN`/`Infinity` or negative `reporters`, non-finite `firstFailureTs`, or non-finite `suspect.ts`) marks rollback ineligible and forces `escalate` tier.
- `validateApproval` independently enforces status (`awaiting_approval`), non-`escalate` tier, finite confidence, reproduction, no ineligibility reason, and membership in the allowed live candidate set.

### Five Authored Scenarios (Static Replay Outcomes)

From [`exhibit-final/manifest.json`](exhibit-final/manifest.json) (recorded deterministic outputs from `src/policy.ts`, `src/local-agents.ts`, and `src/scenarios.ts`):

| ID | Scenario | Score | Tier | Suspect | Approval Gate |
| --- | --- | --- | --- | --- | --- |
| `0` | Toronto `/checkout` — `502 Bad Gateway` | `98/100` | `rollback` | `v42` | Permitted for `v42` |
| `1` | Safari `/login` — `ERR_TOO_MANY_REDIRECTS` | `100/100` | `rollback` | `v42` | Permitted for `v42` |
| `2` | `/search` — `500 index_not_found_exception` | `100/100` | `rollback` | `v42` | Permitted for `v42` |
| `3` | `/checkout` — `500 Internal Server Error` (ambiguous) | `61/100` | `review` | `v43` | Human chooses (`v42` / `v43`) or pages on-call |
| `4` | Sydney — `523 Origin Unreachable` (no bad deploy) | `26/100` | `escalate` | `none` | Refused; page simulated on-call |

---

## Verified Cloudflare Architecture

Configuration verified in [`wrangler.json`](wrangler.json):

- **Worker name:** `incident-room`
- **Entrypoint:** [`src/index.ts`](src/index.ts)
- **Compatibility date:** `2026-09-09`
- **Durable Object binding:** `WORLD` → class `World` (SQLite storage migration tag `v1`)
- **Environment variable:** `EXHIBIT_MODE: "local"` (no `ai` binding declared in `wrangler.json`)

HTTP endpoints exposed by [`src/index.ts`](src/index.ts):

- `GET /` — serves inline dashboard HTML (`src/dashboard.ts`)
- `GET /api/config` — seeded users, cities, and scenario labels
- `GET /api/state` — current Durable Object snapshot, status (`green`/`red`), deploys, incident, and `exhibit` metadata
- `POST /api/tick` — advances synthetic traffic and runs detection
- `POST /api/break` — injects a synthetic fault (`?scenario=0..4` optional)
- `POST /api/approve` — executes simulated rollback if allowed by `validateApproval` (`?version=vNN` optional)
- `POST /api/page` — escalates to simulated on-call engineer
- `POST /api/reset` — resets Durable Object state

When an `AI` binding is supplied **and** `EXHIBIT_MODE` is not `"local"`, [`src/agents.ts`](src/agents.ts) defines these Workers AI model routes (with fallback to `llama-3.3-70b-instruct-fp8-fast` on empty response or error):

- `Traffic`: `@cf/mistralai/mistral-small-3.1-24b-instruct`
- `Deploy`: `@cf/meta/llama-3.1-8b-instruct-fast`
- `Code`: `@cf/qwen/qwen2.5-coder-32b-instruct`
- `Coordinator`: `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (JSON schema output)
- `Reviewer`: `@cf/mistralai/mistral-small-3.1-24b-instruct`

---

## Repository Layout

- `src/` — Worker entrypoint (`index.ts`), deterministic policy (`policy.ts`), synthetic scenarios (`scenarios.ts`), local deterministic mocks (`local-agents.ts`), Workers AI investigator definitions (`agents.ts`), dashboard UI (`dashboard.ts`)
- `tests/policy.test.ts` — Node test suite covering scoring boundaries, fail-closed guards, negated code attribution, approval gates, elimination flow, and all 5 scenarios
- `scripts/check.py` — Project check runner (`types`, `tests`, `demo opens`)
- `exhibit-final/` — Current recorded static replay (`index.html`, `styles.css`, `app.js`, `replay-data.js`, `desktop.png`, `mobile.png`, `manifest.json`, `replay.test.mjs`, `browser-check.mjs`, `build-replay.mjs`, `generate-manifest.mjs`)
- `exhibit-release/`, `exhibit-static/` — Earlier recorded demos (kept for history per [`PROJECT.md`](PROJECT.md))

---

## Runnable Commands and Checks

Install dependencies and run locally:

```bash
npm ci
npm run dev
```

Run the project's verification script (typecheck, unit tests, and headless browser open check on `exhibit-final/index.html`):

```bash
python scripts/check.py
```

Individual commands:

```bash
npm run typecheck
npm test
node --experimental-strip-types --test exhibit-final/replay.test.mjs
```

Preview the recorded static replay locally by opening [`exhibit-final/index.html`](exhibit-final/index.html) directly in a browser (no build step or network access required).

---

## Limitations & License Note

- No real incident data, telemetry, secrets, or production integrations.
- Workers AI investigator routes in `src/agents.ts` are **not** executed in default `EXHIBIT_MODE: "local"` config and have no accuracy evaluation in this repo.
- No `LICENSE` file is present in this repository. Do not assume redistribution terms beyond owner permission.
