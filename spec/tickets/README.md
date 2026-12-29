# Implementation tickets

Source of truth for scope: `spec/product.md`. Stack and design rules: `AGENTS.md`. Coding rules: `CLAUDE.md`.

## Process
One branch and git worktree per ticket. A worker implements it; a separate reviewer approves it; only then is it merged into `main`. Rework goes back to the same worker. Only the orchestrator edits this file.

Tickets are mirrored to GitHub issues: after adding a ticket or changing a status, run `node scripts/sync-tickets.mjs --apply` from `main` (see [issue tracking](../process/issue-tracking.md)).

## Definition of done (every ticket)
- Every acceptance criterion is met and covered by a test where testable.
- `pnpm build` and `pnpm test` pass with no new warnings (bundle budgets included). After T01 also `pnpm test:core` and `pnpm e2e`.
- UI passes axe checks and WCAG AA, and works at 360px and 1280px widths.
- Tests never call live external services; use fakes or recorded fixtures.
- Branch is rebased on current `main`. Commits are local only; nothing is pushed.

## Status
| Ticket | Title | Spec | Depends on | Status |
|---|---|---|---|---|
| T01 | Foundation | stack | - | done |
| T02 | Trip store and backup | F19 | T01 | done |
| T03 | Routing and geocoding providers | F1 | T01 | done |
| T04 | Route builder | F1 | T02, T03 | done |
| T05 | Daily legs and overnights | F2 | T04 | done |
| T06 | Stop details | F5 | T04 | done |
| T07 | Cost estimate | F6 | T04 | done |
| T08 | Discovery along route | F3, F4 | T04 | done |
| T09 | Navigation hand-off and export | F9 | T04 | done |
| T10 | Share link and read-only view | F10 | T04 | done |
| T11 | Optional server | F10, F6 | T07, T10 | done |
| T12 | Installable responsive PWA | F18 | T05-T10 | done |
| T13 | License and self-hosting | F20 | T11 | done |
| T20 | First-run tutorial | usability | T06, T12 | done |
| T14 | Vehicle profile and range (v2) | F7 | v1 | done |
| T15 | EV charging (v2) | F8 | T14 | done |
| T16 | Co-editing (v2) | F11 | T11 | done |
| T17 | GPX/KML import (v2) | F12 | v1 | done |
| T18 | Typical traffic (v2, tier unconfirmed) | F14 | T05, T11 | in progress |
| T19 | Offline access (v2) | F16 | T12 | in progress |
| T21 | Rename a trip from the planning page | F19 | T02 | done |
| T22 | Self-hosting follow-ups | F20 | T13 | in progress |
| T23 | PWA and offline follow-ups | F18 | T12 | in progress |
| T24 | Co-editing follow-ups | F11 | T16 | in progress |
| T25 | Choosing a vehicle changes the shared fuel estimate | F7, F11 | T14, T16 | in progress |
| T26 | Container images and CI | F20 | T13 | done |
| T27 | Helm chart templates | F20 | T13 | done |
| T28 | Argo CD application and first deploy | F20 | T26, T27 | done |
| T29 | Self-hosted map region | F20 | T28 | done |
| T30 | Backups and operations | F20 | T28 | in progress |

Not ticketed: F13 (cut), F15 (cut), F17 (parked).
| T31 | Off-cluster map builds | F20 | T27 | in progress |
| T32 | Server: know who is signed in | F19 | T11 | done |
| T33 | Server: link trips to users | F19 | T32 | done |
| T34 | Web app: signed-in user | F19 | T32 | done |
| T35 | Web app: trips linked to your account | F19 | T33, T34 | done |
| T36 | Helm chart: protect the identity headers | F19, F20 | T27, T32 | done |
| T37 | Show routing coverage on the map | F20 | T31 | in progress |
| T38 | Account page | F19 | T34, T35 | in progress |
| T39 | Sign in with Google or a passkey, and merge duplicate accounts | F19, F20 | T38, T40 | todo |
| T40 | Turn accounts on in production | F19, F20 | T28, T35, T36 | in progress |
| T41 | Keep vehicles in your account | F7, F19 | T33, T35 | done |
| T42 | Trips save to your account and load on every visit | F19 | T35, T38 | done |
