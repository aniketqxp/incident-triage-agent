# Incident Room — final static exhibit

Source repository root: `D:/Desktop/Main/Projects/cloudflare-agents/incident-triage-agent`  
Source commit: `ce8af69a8e524869c98ef3e556dc8d261f134ee7` (corrected policy, #422)  
Source Git tree: `8b656bd64f6fff30e71b32a215d1bc2fd5aa2fa0`  
Artifact: `exhibit-final/` is an uncommitted local addition, not part of that commit. No public release or deployment was performed.

Open `index.html` directly. The four browser files `index.html`, `styles.css`, `app.js`, and `replay-data.js` are the self-contained static entry point. The remaining files document or verify the exhibit; regeneration requires the surrounding repository and Node.js with TypeScript stripping. No account, credentials, network services, infrastructure, or build step are needed to view it.

## Outcomes and interpretation

The generator imports the policy, deterministic local investigator mocks, and five scenario definitions from the source commit. The scenario results are 98/rollback, 100/rollback, 100/rollback, 61/review, and 26/escalate. Review allows a human to choose an eligible candidate; escalation refuses rollback. The display includes the evidence points and approval checks produced by the source policy, both eligible and failed-reproduction 85-point cases, and fixtures for negated attribution, negative reporters, non-finite critical inputs, and failed reproduction. In particular, the source policy gives negative reporters zero points but does not independently bar rollback; malformed non-finite inputs do bar it. Failed reproduction bars approval even if other evidence gives a high score.

These are hand-weighted policy scores, not calibrated probabilities or accuracy. Traffic, deploys, investigators, probe outcomes, rollback, and on-call actions are synthetic. The generator constructs a deterministic probe match and repeats that result for the displayed attempts; no actual network probes or real actions occur. Browser approval and elimination use local mirrors of the source policy. Historical local Durable Object exercise claims come from the previous exhibit README and were not independently rerun for this release.

## Provenance and rights

The visual template derives from the repository's `src/dashboard.ts` at `c6eeebd` and its `exhibit-static/` adaptation at `c5c873f`. The inline SVG map and CSS are carried forward from that repository; the final static page bundles no Leaflet, map tiles, external fonts, or other third-party assets. System fonts are selected by the viewer's device. Git history attributes the four source commits through `ce8af69` to **Aniket Shinde**. Synthetic scenario deploy names are fictional labels, not author attribution. No LICENSE or NOTICE file was found in the source repository; no license or permission for redistribution can be inferred from the available files. Confirm rights with the author before publishing or redistributing.

## Verification

- `npm test` and `npm run typecheck` passed against the source policy.
- `node --experimental-strip-types --test exhibit-final/replay.test.mjs` checks recorded outcomes, boundaries, guards, and static asset integrity.
- `node exhibit-final/browser-check.mjs` opened the actual `file://` entry point in headless Chrome at 1440×1000 and 390×844, checked five scenarios are offered, exercised approval, review elimination and refusal, checked the guard traces and mobile width, and observed no HTTP requests from the page. It saves `desktop.png` and `mobile.png`; desktop shows an eligible approval and the guard fixtures, mobile shows the denied attempt. These are full-page captures.
- `node --experimental-strip-types exhibit-final/build-replay.mjs` regenerates the synthetic data. Run `node exhibit-final/generate-manifest.mjs` after changing packaged files. The browser check uses a local Chrome debugging connection; it does not contact a remote service. `CHROME_PATH` can select another Chrome executable.

`manifest.json` covers the listed package files with raw SHA-256 and byte lengths, excluding itself to avoid a self-referential hash. The handoff reports raw SHA-1 and SHA-256 for all final files, including the manifest.
