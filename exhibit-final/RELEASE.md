# Incident Room — final static exhibit

Base canonical commit: `d136786f2274dd56e11da7f5d8f8a9dc7a541c07` (tree `584dbbd351b3bbc2fe4fe11bc62b28ffa3e0a628`)
Prior policy source commit: `f9ae4dde89545db25ba014d14ec34b0da5f74a83` (tree `df41d410337633fd592f6e4de36f80ffae72b731`)
Note: `exhibit-final/` is regenerated from the current working tree (which includes `validateApproval` hardening applied on top of `d136786`). Exact SHA-256 hashes and byte counts for the three imported source modules (`src/policy.ts`, `src/local-agents.ts`, `src/scenarios.ts`) are recorded under `sourceFiles` in `replay-data.js` and `manifest.json` so the build is reproducible without claiming the base commit equals the post-join commit. No public deployment was performed.

Open `index.html` directly. The four browser files `index.html`, `styles.css`, `app.js`, and `replay-data.js` are the self-contained static entry point. The remaining files document or verify the exhibit; regeneration requires the surrounding repository and Node.js with TypeScript stripping. No account, credentials, network services, infrastructure, or build step are needed to view it.

## Outcomes and interpretation

The generator imports the policy, deterministic local investigator mocks, and five scenario definitions from `src/`. The scenario results are `98/rollback`, `100/rollback`, `100/rollback`, `61/review`, and `26/escalate`. Review allows a human to choose an eligible candidate; escalation refuses rollback. The display includes the evidence points and approval checks produced by the source policy, both eligible and failed-reproduction 85-point cases, and fixtures for negated attribution, negative reporters, non-finite critical inputs, and failed reproduction. In current `src/policy.ts`, negative reporters and non-finite critical inputs are treated as malformed critical evidence, force `escalate`, and are refused by `validateApproval`. Failed reproduction bars approval even when other evidence gives a high score.

`validateApproval` enforces `status === 'awaiting_approval'`, `tier` in `{'rollback', 'review'}`, `reproduced === true`, no `rollback_ineligible_reason`, valid `confidence` (`0..1` finite when defined; `undefined` is preserved for the post-rollback elimination step in `src/index.ts` and `app.js`), and membership in the allowed live candidate set.

These are hand-weighted policy scores, not calibrated probabilities or accuracy. Traffic, deploys, investigators, probe outcomes, rollback, and on-call actions are synthetic. The generator constructs a deterministic probe match and repeats that result for the displayed attempts; no actual network probes or real actions occur. Browser approval and elimination use local mirrors of the source policy. Historical local Durable Object exercise claims come from the previous exhibit README and were not independently rerun for this release.

## Provenance and rights

The visual template derives from the repository's `src/dashboard.ts` at `c6eeebd` and its `exhibit-static/` adaptation at `c5c873f`. The inline SVG map and CSS are carried forward from that repository; the final static page bundles no Leaflet, map tiles, external fonts, or other third-party assets. System fonts are selected by the viewer's device. Synthetic scenario deploy names are fictional labels, not author attribution. No `LICENSE` or `NOTICE` file was found in the source repository; confirm rights with the author before publishing or redistributing.

## Verification

- `npm run typecheck` and `npm test` verify types and the source policy suite (including fail-closed guards for negative reporters, missing/unknown tier or status, missing reproduction, and non-finite or out-of-range confidence).
- `node --experimental-strip-types exhibit-final/build-replay.mjs` regenerates `replay-data.js` and pins `sourceFiles` SHA-256 hashes.
- `node exhibit-final/browser-check.mjs` opens the `file://` entry point in headless Chrome at `1440×1000` and `390×844`, checks five scenarios are offered, exercises approval, review elimination and refusal, checks guard traces and mobile width, observes zero HTTP requests, and saves `desktop.png` and `mobile.png`.
- `node exhibit-final/generate-manifest.mjs` updates `manifest.json` with `sourceFiles` and raw SHA-256/byte counts for the 12 packaged files (excluding itself).
- `node --experimental-strip-types --test exhibit-final/replay.test.mjs` checks provenance, `sourceFiles` hashes, recorded outcomes, boundaries, guards, `validateApproval` fail-closed cases, static asset hygiene, and `manifest.json` integrity.
