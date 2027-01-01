# Incident Room — Independent Static Replay

> Base commit: `ce8af69a8e524869c98ef3e556dc8d261f134ee7`  
> Original dashboard/runtime (`src/*`, `wrangler.json`, `tsconfig.json`, `package.json`, `tests/*`) and `cloudflare-code-reviewer` are **unchanged**.

## What

A standalone, zero-dependency static HTML/CSS/JS replay of the **Incident Room** exhibit, suitable for eventual free static hosting (GitHub Pages, Cloudflare Pages, Netlify, or local `file://` preview). It retains the original dark visual language (`#0d1117` / `#161b22` / `#f6821f` / `#3fb950` / `#f85149` / `#d29922`), inline dark SVG world map with 110 seeded synthetic users, and all five synthetic incident scenarios.

## How

- `build-replay.mjs` imports the **actual** pure modules from `../src/`:
  - `src/policy.ts` (`detectSignature`, `extractCodeNamed`, `scoreEvidence`, `validateApproval`, `formatPolicySummary`)
  - `src/local-agents.ts` (deterministic mocked investigators)
  - `src/scenarios.ts` (the five synthetic scenarios, baseline deploys, decoys, cities/browsers/routes)
- It emits `replay-data.js` as a browser-safe global (`window.INCIDENT_REPLAY_DATA`) containing explicitly labeled **recorded deterministic outcomes** — no `fetch()`, no CORS dependency, no build step, and no network access required.
- `app.js` mirrors `validateApproval` and `nextEliminationState` from `src/policy.ts` to enforce the human approval gate, review-tier manual choice/elimination flow, and hard refusal in the `escalate` tier.
- The **Policy threshold boundaries** inspector includes `49 -> escalate`, `50 -> review`, `84 -> review`, and both `85 -> rollback` with reproduction and `85 -> review` without reproduction, computed by `src/policy.ts`.

### Provenance distinction

| Layer | Prior exercised local Durable Object (`c6eeebd`) | Current static replay (`exhibit-final/`) |
| --- | --- | --- |
| Runtime | `wrangler dev --local` + World Durable Object | Browser-only static HTML/CSS/JS |
| Detection & Probe | Previous README reports a local synthetic run | Signature from `src/policy.ts`; synthetic probe match and repeated-attempt result constructed by the generator |
| Investigators | Local deterministic mocks (`src/local-agents.ts`) | Recorded outputs from `src/local-agents.ts` |
| Evidence Policy & Approval Gate | Executed in DO via `src/policy.ts` | Pre-verified by `src/policy.ts` + mirrored in `app.js` |
| External AI / Network / Infra | None | None |

## How well

All five synthetic scenarios and policy boundaries are covered by automated tests in `replay.test.mjs`:

- **Scenario 0** (`Toronto /checkout — 502 Bad Gateway`): **98/100** (`rollback` tier), suspect `v42`, human approval gate permits simulated rollback, followed by simulated `5/5` probe pass and resolution.
- **Scenario 1** (`Safari /login — ERR_TOO_MANY_REDIRECTS`): **100/100** (`rollback` tier), suspect `v42`.
- **Scenario 2** (`/search — 500 index_not_found_exception`): **100/100** (`rollback` tier), suspect `v42`.
- **Scenario 3** (`/checkout — 500 Internal Server Error`, ambiguous): **61/100** (`review` tier), one-click rollback refused; human picks between `v42` and `v43`, with elimination policy verified when the wrong candidate is rolled back.
- **Scenario 4** (`Sydney — 523 Origin Unreachable`, no bad deploy): **26/100** (`escalate` tier), rollback strictly refused by `validateApproval`; human pages simulated on-call engineer for edge PoP failover and simulated `5/5` probe pass.
- **Boundaries**: `49` -> `escalate`, `50` -> `review`, `84` -> `review`, and `85` -> `rollback` when eligible or `review` when reproduction fails.

## Honest limitations

- **Static replay, not a live Durable Object**: This folder replays recorded deterministic outcomes in the browser; it does not run Cloudflare Workers, Durable Objects, or live traffic simulation.
- **Synthetic traffic and mocked investigators**: No real users, telemetry, logs, or external LLM calls are used. Investigator findings come from deterministic rule-based mocks (`local-deterministic-mock`).
- **Hand-weighted policy heuristic**: The 85-point rollback threshold and 50-point review threshold are explicit hand-weighted policy numbers, **not** calibrated statistical accuracy or production SLO guarantees.
- **Simulated remediation**: Rollbacks, on-call paging, and 5/5 recovery probes modify only in-memory browser state and touch no real systems, secrets, or infrastructure.
- **Inline SVG map only**: Leaflet CDN tiles are intentionally omitted so the static bundle makes zero external network requests.

## Commands

Regenerate deterministic replay data and manifest:

```bash
node --experimental-strip-types exhibit-final/build-replay.mjs
node exhibit-final/generate-manifest.mjs
```

Run tests (original suite + static replay suite):

```bash
npm test
node --experimental-strip-types --test exhibit-final/replay.test.mjs
```

Preview locally (no build step, no network required):

- Open `exhibit-final/index.html` directly in a browser, or
- Serve `exhibit-final/` with any static HTTP server (no deployment performed).

Guard fixtures show negative reporters, non-finite critical evidence, failed reproduction, and a negated code attribution. Each fixture is generated by the actual policy and approval gate. The probe is a deterministic synthetic match repeated for the displayed attempts; it is not an actual network probe. Recovery actions and probes are simulated in browser memory.
