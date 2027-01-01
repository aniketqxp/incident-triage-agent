# Incident triage agent

Takes in alerts and answers with how bad it is, the likely cause and what to do next, on a live dashboard. Runs on Cloudflare.

## Run and check

- Run: `npm ci`, then `npm run dev`.
- Check: `python scripts/check.py`. It checks the types, runs the tests and opens the recorded demo. Work joins only if nothing here that passes today stops passing.

## Where things live

- Current version: the private repo `aniketqxp/incident-triage-agent`. Every task starts from it and ends in it.
- Old unsorted changes: branches named `leftovers/<date>` in the private repo. Lines of work that never joined: `before-<date>/*`.
- Data: No stored data.

## Decisions

- 2027-01-01: `exhibit-final/` is the newest recorded demo. `exhibit-release/` and `exhibit-static/` are the earlier ones.

## Tried, not kept

