# Incident Triage replay: staged, not promoted

Date: 2026-12-30. Owner confirmed rights and approved the sample-only replay. This does not cover the repository or source history, and grants no licence.

## IDs

- Team: `team_BSEzGUO22gwTJ9Px4ylzG8vS` (`aniketqxps-projects`, Hobby plan)
- Project: `aniket-incident-triage`, `prj_TZLVZZcO7jJyhkN6RfKTpn4qljH3` (returned "Project not found" before creation)
- Deployment: `dpl_5HPnynQRFtu6osGDEofCRFGaf3AP`
- Deployment URL: `https://aniket-incident-triage-7bnabwwbb-aniketqxps-projects.vercel.app`
- Source commit: `2630e86580880aaf7dd0063596cf35c31197f526`, `exhibit-release/site/`

## State

- `readyState` READY, `target` production, `readySubstate` STAGED, source `cli`.
- Deployed with `vercel deploy --prod --skip-domain` (CLI 69.11.1), using project and org ID variables.
- Deployment `alias` list is empty (the API also reports `aliasAssigned: true`). No Git link, no framework.
- The project lists its default domain `aniket-incident-triage.vercel.app`; it returned HTTP 404.
- The deployment URL returned HTTP 302 to an unauthenticated request. Project protection is `all_except_custom_domains` and was not changed.

## Vercel stored source files (exactly four)

Each file was downloaded from Vercel and compared byte for byte with the staged copy. The UID equals the raw SHA-1.

| Stored path | UID / raw SHA-1 | SHA-256 | Bytes |
|---|---|---|---:|
| `src/app.js` | `1307c1c989266f27d64d8a7fbc1740442b798653` | `e18b599380e85a2ff9c92df97c95aa226e7a9fbea81a476c2aa8fd3acbac0cd0` | 22737 |
| `src/index.html` | `bd687aa55defc835dba6a3f689d2950b0e6e9d6f` | `8e695c3dc4bf6d70f3c2b0da426ef217b045a8b81032c9cfe7ff7655b0be28f4` | 4205 |
| `src/replay-data.js` | `eec87bdaee3c032402b749a8124100d13515cf62` | `433277b85cda4d003e1090277c2cdfb6be23c51bfb2e09498a20e63cd92aac64` | 61919 |
| `src/styles.css` | `3732e269c3f7be46b78445a3c73c3454207c7d64` | `c4a03b5f2e76affdff8f9e0d646cb7e695f88414ba7d4b97a256118f44cd06d7` | 9242 |

SHA-256 values match the four given for release.

## Not done

No promotion, domain change, project settings change, link, env pull or delete. The page was not checked in a browser on Vercel. This report is not committed.

## Note on content

The page and replay data show the local policy-fix commit hash `f9ae4dd`, and name `src/*.ts` files that are not published. The replay data also holds synthetic deploy diffs and fictional author names.
