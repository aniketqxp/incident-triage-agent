# Incident Room: corrected static release candidate

Local only. Nothing was published, deployed or pushed.

## Commits (branch `release/reporter-guard`, repository `incident-triage-agent`)

- Policy fix and test: `f9ae4dde89545db25ba014d14ec34b0da5f74a83` (on top of `ce8af69`). The replay data and page header cite this commit.
- Frozen candidate and screenshots: `2630e86580880aaf7dd0063596cf35c31197f526`
- Git tree of `exhibit-release/site/`: `57ea8b11f0a983412d0a0609444e679c0365f610`

## Candidate inventory (exactly four files)

| File | Bytes | SHA-256 |
|---|---:|---|
| `exhibit-release/site/app.js` | 22737 | `e18b599380e85a2ff9c92df97c95aa226e7a9fbea81a476c2aa8fd3acbac0cd0` |
| `exhibit-release/site/index.html` | 4205 | `8e695c3dc4bf6d70f3c2b0da426ef217b045a8b81032c9cfe7ff7655b0be28f4` |
| `exhibit-release/site/replay-data.js` | 61919 | `433277b85cda4d003e1090277c2cdfb6be23c51bfb2e09498a20e63cd92aac64` |
| `exhibit-release/site/styles.css` | 9242 | `c4a03b5f2e76affdff8f9e0d646cb7e695f88414ba7d4b97a256118f44cd06d7` |

Publish only the contents of `exhibit-release/site/`. `tools/`, this file and the screenshots are not part of the candidate.

## Screenshots (headless Chrome, full page)

| File | Bytes | SHA-256 |
|---|---:|---|
| `exhibit-release/desktop.png` | 254676 | `9fdadd506156b151e7f687a3d095e185545613069b23942a67807846de2e8803` |
| `exhibit-release/mobile.png` | 227491 | `ace4338eeed6f31743993054dc2d51b932cdfd60b99f1ddfe4c5c921f47e7d6d` |

- `desktop.png`: 1440px wide, scenario 0, awaiting approval.
- `mobile.png`: 390px wide, scenario 4, after the blocked rollback attempt.

## Changes

- A negative reporter count is now malformed critical evidence: tier `escalate`, not rollback eligible, approval refused. Zero and positive counts behave as before. The fixture still shows 90/100 from the other signals; the guard overrides the score.
- "Confidence N%" is now "Policy score N/100" in policy messages and the UI. It is a hand-weighted heuristic, not calibrated accuracy.
- At 980px and below, the selector, incident decision flow and deploy log come before the map, counters and diagnostics. Desktop keeps its two columns and styles.

## Checks

- `npm test` with the new test, before the fix: 21 of 22 pass; the new one fails (`expected 'escalate'`, `actual 'rollback'`).
- `npm test` after the fix: 22 of 22 pass. `npm run typecheck`: clean (covers `src/` only).
- `node --experimental-strip-types --test exhibit-release/tools/replay.test.mjs`: 11 of 11 pass. This adapts the `exhibit-final` suite: paths and commit updated, one negative-reporter test added, manifest hash test removed (inventory is above).
- `node exhibit-release/tools/browser-check.mjs`: passed. Negative fixture shows approval refused; approve and elimination paths resolve; scenario 4 refuses rollback; mobile order correct with no horizontal overflow; desktop columns restored after resize; no HTTP(S) requests. It rewrites the screenshots.
- Regenerate replay data: `node --experimental-strip-types exhibit-release/tools/build-replay.mjs`.

## Limits

- Traffic, investigators, probes, rollbacks and paging are synthetic, mocked or simulated. No real system is touched.
- The browser approval gate mirrors `src/policy.ts`; it does not import it. The negative case appears as a recorded fixture, not a selectable scenario.
- The Durable Object / Worker runtime was not run.
- `src/dashboard.ts` (live dashboard) was not reviewed or changed for score labelling.
- `exhibit-final/` is left untouched and untracked. It still has the old behaviour; do not release it.
- Rights: no LICENSE or NOTICE file was found. No licence or redistribution right is assumed; confirm rights with the author before publishing.
