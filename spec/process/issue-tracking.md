# Issue tracking

Tickets live in `spec/tickets/`. GitHub issues and the "Roadtrip Planner" Project mirror them, one way: files to GitHub. The rule for agents is in [`AGENTS.md`](../../AGENTS.md).

## Field mapping

| Repo | GitHub |
|---|---|
| `spec/tickets/T05-*.md` and its status row | issue `T05: <title from the table>` |
| Ticket file without its heading | issue body, with a link to the file |
| `Depends on`, `Spec`, `Status` columns | lines at the end of the issue body |
| `done` | issue closed as completed |
| `todo`, `in progress` | issue open |
| `todo` / `in progress` / `done` | Project "Status": Todo / In Progress / Done |

An issue is matched to its ticket by the first line of its body, `<!-- ticket: T05 -->`, and only if its author has write access to the repo. Issue numbers do not equal ticket numbers. `@name` is put in backticks so that no one is notified.

## Commands

Run from the repo root on an up-to-date `main`. They need Node and a logged-in `gh`.

    node scripts/sync-tickets.mjs           # dry run: prints what would change
    node scripts/sync-tickets.mjs --apply   # makes the changes
    node scripts/sync-tickets.mjs --check   # exit 0 in step, 1 drift, 2 failure

Tests: `pnpm test:scripts`.

The links in issue bodies point at `main` on GitHub, so they work only once the files are pushed.

## Setup

Issues need the `repo` scope. The Project needs one more, granted interactively:

    gh auth refresh -s project

Without it the sync handles issues only and says the Project was skipped; `--check` then covers issues only. With it, the next `--apply` creates the Project if there is none, links it to the repo, adds each issue and sets its Status. A new Project is private; change that in its settings if wanted.

## Failure handling

- **A run stops part way:** wait a minute, then run it again. Issues are found by their marker. GitHub's issue list can lag a few seconds behind, so a run made straight after another may plan to create the newest issues again; do not `--apply` that.
- **"no ticket file for issue #n":** an issue that did not come from a ticket, or a second copy. The sync leaves it alone. Turn it into a ticket, or close it by hand.
- **An edit made on GitHub:** the next `--apply` overwrites title, body and open/closed state. Put the change in the ticket file. Comments and labels are left alone.
- **A status table error:** every row needs a ticket file, every file a row, and the status must be `todo`, `in progress` or `done`. Nothing is sent to GitHub until that holds.
- **A ticket removed from the repo:** its issue is reported, not closed or deleted.
