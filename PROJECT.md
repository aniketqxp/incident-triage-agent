# Incident triage agent

Takes in alerts and answers with how bad it is, the likely cause and what to do next, on a live dashboard. Runs on Cloudflare.

## Run and check

- Run: `npm ci`, then `npm run dev`.
- Check: `python scripts/check.py`. It checks the types, runs the tests and opens the recorded demo. Work joins only if nothing here that passes today stops passing.

## Where things live

- Current version: this public repo. Every task starts from it, and finished work goes straight into it.
- Old unsorted changes: kept privately by the owner, not in this repo.
- Data: No stored data.

## Decisions

- 2027-01-01: `exhibit-final/` is the newest recorded demo. `exhibit-release/` and `exhibit-static/` are the earlier ones.

## Tried, not kept

