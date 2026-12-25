# Current orchestration loop: handoff

Written 2026-12-20. Check the state below against `git` before acting; it may have moved.

## The job

Implement every ticket in `spec/tickets/` (from `spec/product.md`), then have it all on `origin/main`.

Rules set by the user:
- One git worktree and branch per ticket, one worker subagent per ticket.
- A separate reviewer subagent checks the work before the branch is merged into `main`.
- If the reviewer asks for rework, send the findings to the **same worker**, then back to the **same reviewer**.
- Push `main` to `origin` after every merge. Ticket branches stay local.
- Every subagent prompt must require a time limit on all fetches and network commands, so work never stalls.
- If the user rejects a tool call or says stop, stop. Don't retry it or work around it.

Read first: `AGENTS.md` (stack and design rules), `CLAUDE.md` (coding rules), `spec/architecture.md`, `spec/tickets/README.md` (status table and definition of done).

The process needs an agent that can spawn and message other agents. A worker or reviewer only needs its own ticket and the "Subagent rules" below.

## State right now

Updated 2026-12-25. `spec/tickets/README.md` has the status of each ticket.

- T01-T17, T20 and T21 are done and merged. Check `git status` for commits not yet pushed.
- T18 and T19 wait on the user; don't start them without an answer:
  - T18: F14's tier was only assumed to be v2, and no traffic data source is chosen.
  - T19: offline map tiles need a source that allows caching. The current OSM raster tiles don't; PMTiles was suggested.
- The leftover minor review items from T12, T13, T15 and T16 are their own tickets (T22 onward).
- `.claude/` and the worktree `.claude/worktrees/v2-dashboard-brainstorm` are not the loop's; leave them.

## Environment

- Node is not on the default PATH: `export PATH=$HOME/.nvm/versions/node/v24.24.0/bin:$PATH`
- Package manager: pnpm. Angular 22.
- Worktrees: `../roadtrip-planner-worktrees/T<nn>`; branches `ticket/T<nn>-<slug>`.
- `gh`, Docker (with Compose v2), Helm and Chrome are installed. The `gh` token has no `project` scope (checked 2026-12-25).
- `npx` is only on the PATH after the export above; the `angular-cli` MCP server fails to start without it.

New worktree:

    git worktree add -b ticket/T14-vehicles ../roadtrip-planner-worktrees/T14 main

## Merge checks

    pnpm install --frozen-lockfile
    pnpm build && pnpm build:server
    pnpm test && pnpm test:core && pnpm test:server && pnpm test:scripts
    E2E_PORT=4300 pnpm e2e --workers=2 --timeout=60000

Merge with `git merge --no-ff ticket/<branch>`. Push only if everything passes. After a push, update the status table and run the ticket sync (see [issue tracking](issue-tracking.md)).

Last approved T20 branch results: build 398.68 kB of a 500 kB budget, 168 app tests, 227 core, e2e 75 passed and 5 skipped (PWA tests on the phone project).

## Subagent rules (put these in every prompt)

- Work only in your own worktree. Never touch the main checkout or switch branches.
- Start commands with the PATH export and `cd` into the worktree.
- Read the ticket, `spec/tickets/README.md`, `spec/architecture.md`, `AGENTS.md`, `CLAUDE.md` and the relevant `spec/product.md` feature.
- Hard time limit on every fetch, network and long-running command (`curl --max-time 30`, `timeout 600 pnpm e2e`). `WebFetch` has no timeout, so use `curl`. On failure or rejection, note it as unverified and carry on; never work around a rejection.
- Never change `projects/roadtrip-planner/public/map-style.json`; the user chose live OSM raster tiles.
- Never weaken or disable the e2e live-tile guards (`e2e/fixtures.ts`, the `sw.js` bypass, the DNS block). The permission system blocked one attempt.
- Tests never call live services.
- Commit locally, never push. Stop only processes you started. Don't spawn agents.
- End commit messages with the attribution lines your own session gives. This loop used:

      Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
      Claude-Session: https://claude.ai/code/session_01D1dSyBfT5ib9UrALNGodxp

- Give each agent its own `E2E_PORT` (workers used 43xx by ticket number, reviewers 431x-433x).

**Worker** adds: implement the ticket; keep edits to shared files small; merge current `main` before final checks; report real command results and anything unmet or unverified.

**Reviewer** adds: read-only; compare with `git diff main...HEAD`; run the checks itself; block only on real bugs, data loss, security holes, broken criteria, false claims or failing checks; reply APPROVE or CHANGES REQUIRED with `file:line`, problem and fix.

## Files that belong to the user

- `public/map-style.json` (their commit `414012a`).
- `public/map-style-vector.json` (committed by the user in `4a586b4`). Don't edit or delete it.

## Known gaps to report, not hide

- No route, matrix or place search has been verified end to end against live servers. Public Overpass requests failed (busy or timed out).
- Routing expects Valhalla at the configured address; none runs locally.
- The Docker stack has never been built or started.
- Not tried on a real phone (install, touch drag) or with a screen reader.
- Apple Maps waypoint limit, the toll default (one road's rate) and the fuel region outlines are unverified or hand-made.
- `prettier --check` across the repo warns on many files.

## Common snags

- Under load, e2e and `app.spec.ts` can time out. Rerun with a longer `--timeout` and say so.
- IndexedDB `TransactionInactiveError` / `AbortError` lines in the e2e log have appeared alongside passing runs.
- Parallel branches conflict mostly in `spec/architecture.md`, `README.md`, `package.json` and the lockfile.
