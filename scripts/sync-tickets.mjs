#!/usr/bin/env node
// Mirrors spec/tickets to GitHub Issues and a GitHub Project, one way (files to GitHub).
// Setup and field mapping: spec/process/issue-tracking.md.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_TITLE = 'Roadtrip Planner';
/** Ticket status to the option of the Project's built-in "Status" field. */
export const STATUSES = { todo: 'Todo', 'in progress': 'In Progress', done: 'Done' };

const TICKET_DIR = 'spec/tickets';
const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];
const marker = (id) => `<!-- ticket: ${id} -->`;

// --- Ticket files ------------------------------------------------------------

/** Rows of the status table in spec/tickets/README.md. */
export function parseStatusTable(markdown) {
  const rows = new Map();
  for (const line of markdown.split('\n')) {
    if (!/^\|\s*T\d+\s*\|/.test(line)) continue;
    const cells = line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|');
    if (cells.length !== 5) throw new Error(`Status row needs 5 columns: ${line}`);
    const [id, title, spec, dependsOn, status] = cells.map((cell) => cell.trim());
    if (!Object.hasOwn(STATUSES, status)) throw new Error(`${id}: unknown status "${status}"`);
    if (rows.has(id)) throw new Error(`${id}: listed twice in the status table`);
    rows.set(id, { id, title, spec, dependsOn, status });
  }
  return rows;
}

/** Joins the status table with the ticket files. `files` maps file name to content. */
export function parseTickets(table, files) {
  const rows = parseStatusTable(table);
  const tickets = [];
  const seen = new Set();
  for (const [file, content] of Object.entries(files)) {
    const id = /^(T\d+)-.*\.md$/.exec(file)?.[1];
    if (!id) continue;
    if (seen.has(id)) throw new Error(`${id}: more than one ticket file`);
    seen.add(id);
    const row = rows.get(id);
    if (!row) throw new Error(`${file}: no row in the status table`);
    const text = content
      .replace(/\r\n/g, '\n')
      .replace(/^# .*\n/, '')
      .trim();
    tickets.push({ ...row, file, text });
  }
  const missing = [...rows.keys()].filter((id) => !seen.has(id));
  if (missing.length) throw new Error(`No ticket file for: ${missing.join(', ')}`);
  return tickets.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

/**
 * Puts every `@name` in backticks so that GitHub notifies nobody. Text already in a code span or
 * fenced block is left alone, as are email addresses.
 */
export function neutralizeMentions(markdown) {
  const code =
    /(^(?:```|~~~)[\s\S]*?(?:^(?:```|~~~)[^\n]*$|(?![\s\S]))|(`+)(?:(?!\n\n)[\s\S])*?\2)/gm;
  const mention = /(?<![A-Za-z0-9_])@[A-Za-z0-9](?:[\w./-]*[A-Za-z0-9_])?/g;
  let out = '';
  let last = 0;
  for (const match of markdown.matchAll(code)) {
    out += markdown.slice(last, match.index).replace(mention, '`$&`') + match[0];
    last = match.index + match[0].length;
  }
  return out + markdown.slice(last).replace(mention, '`$&`');
}

export function issueTitle(ticket) {
  return neutralizeMentions(`${ticket.id}: ${ticket.title}`);
}

export function issueBody(ticket, repo) {
  const path = `${TICKET_DIR}/${ticket.file}`;
  return [
    marker(ticket.id),
    neutralizeMentions(ticket.text),
    '',
    '---',
    `Status: ${ticket.status}  `,
    `Depends on: ${neutralizeMentions(ticket.dependsOn)}  `,
    `Spec: ${neutralizeMentions(ticket.spec)}`,
    '',
    `Mirrored from [${path}](https://github.com/${repo}/blob/main/${path}).` +
      ' Edit the file, not this issue: the next sync overwrites changes made here.',
  ].join('\n');
}

// --- Planning ----------------------------------------------------------------

const normalize = (text) => (text ?? '').replace(/\r\n/g, '\n').trim();

/**
 * Matches issues to tickets by the marker on the first line of the body. The repo is public, so a
 * marker only counts on an issue written by someone with write access.
 */
export function matchIssues(issues) {
  const byTicket = new Map();
  const other = [];
  for (const issue of [...issues].sort((a, b) => a.number - b.number)) {
    if (issue.pull_request) continue;
    const id = /^<!-- ticket: (T\d+) -->/.exec(issue.body ?? '')?.[1];
    if (id && TRUSTED.includes(issue.author_association) && !byTicket.has(id)) {
      byTicket.set(id, issue);
    } else {
      other.push(issue);
    }
  }
  return { byTicket, other };
}

export function planIssues(tickets, issues, repo) {
  const { byTicket, other } = matchIssues(issues);
  const actions = [];
  for (const ticket of tickets) {
    const issue = byTicket.get(ticket.id);
    const title = issueTitle(ticket);
    const body = issueBody(ticket, repo);
    const state = ticket.status === 'done' ? 'closed' : 'open';
    if (!issue) {
      actions.push({ type: 'create', id: ticket.id, title, body, state });
      continue;
    }
    const patch = {};
    if (issue.title !== title) patch.title = title;
    if (normalize(issue.body) !== normalize(body)) patch.body = body;
    if (issue.state !== state) {
      patch.state = state;
      patch.state_reason = state === 'closed' ? 'completed' : 'reopened';
    }
    if (Object.keys(patch).length) {
      actions.push({ type: 'update', id: ticket.id, number: issue.number, patch });
    }
  }
  const ids = new Set(tickets.map((ticket) => ticket.id));
  const orphans = [
    ...other,
    ...[...byTicket].filter(([id]) => !ids.has(id)).map(([, issue]) => issue),
  ].sort((a, b) => a.number - b.number);
  return { actions, orphans };
}

/**
 * What the Project needs. `state` is `{ project, linked, items }`, where `project` is null when it
 * does not exist and `items` lists `{ url, status }`. `issueUrls` maps ticket id to issue URL; a
 * ticket whose issue does not exist yet has none.
 */
export function planProject(tickets, issueUrls, state) {
  const actions = [];
  if (!state.project) actions.push({ type: 'create-project' });
  if (!state.linked) actions.push({ type: 'link-project' });
  const items = new Map(state.items.map((item) => [item.url, item]));
  for (const ticket of tickets) {
    const url = issueUrls.get(ticket.id);
    const item = url ? items.get(url) : undefined;
    const status = STATUSES[ticket.status];
    if (!item) actions.push({ type: 'add-item', id: ticket.id, url });
    if (item?.status !== status) {
      actions.push({ type: 'set-status', id: ticket.id, url, status });
    }
  }
  return actions;
}

// --- GitHub ------------------------------------------------------------------

export class MissingScopeError extends Error {}

/** Runs `gh` with a time limit and returns its output. */
export function runGh(args, input) {
  const result = spawnSync('gh', args, {
    input,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw new Error(`gh ${args[0]} ${args[1]}: ${result.error.message}`);
  if (result.status !== 0) {
    const message = `gh ${args[0]} ${args[1]} failed: ${result.stderr.trim()}`;
    if (/missing required scopes|INSUFFICIENT_SCOPES|read:project/.test(result.stderr)) {
      throw new MissingScopeError(message);
    }
    throw new Error(message);
  }
  return result.stdout;
}

const json = (gh, args, input) => JSON.parse(gh(args, input));

const api = (gh, method, path, data) =>
  json(gh, ['api', '--method', method, path, '--input', '-'], JSON.stringify(data));

export function listIssues(gh, repo) {
  // --slurp wraps the pages in one array.
  return json(gh, [
    'api',
    '--paginate',
    '--slurp',
    `repos/${repo}/issues?state=all&per_page=100`,
  ]).flat();
}

/** Applies the issue actions and returns ticket id to issue URL for every ticket with an issue. */
export function applyIssues(gh, repo, actions, log) {
  const urls = new Map();
  for (const action of actions) {
    if (action.type === 'create') {
      const { title, body } = action;
      const issue = api(gh, 'POST', `repos/${repo}/issues`, { title, body });
      urls.set(action.id, issue.html_url);
      if (action.state === 'closed') {
        api(gh, 'PATCH', `repos/${repo}/issues/${issue.number}`, {
          state: 'closed',
          state_reason: 'completed',
        });
      }
      log(`created #${issue.number} for ${action.id}`);
    } else {
      api(gh, 'PATCH', `repos/${repo}/issues/${action.number}`, action.patch);
      log(`updated #${action.number} for ${action.id}`);
    }
  }
  return urls;
}

export function readProject(gh, owner, repo) {
  const [ownerName, name] = repo.split('/');
  const { projects } = json(gh, [
    ...['project', 'list', '--owner', owner, '--format', 'json', '--limit', '100'],
  ]);
  const project = projects.find((p) => p.title === PROJECT_TITLE && !p.closed) ?? null;
  if (!project) return { project, linked: false, items: [] };

  const query = `query($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) { projectsV2(first: 100) { nodes { id } } } }`;
  const linked = json(gh, [
    ...['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${ownerName}`, '-f', `name=${name}`],
  ]).data.repository.projectsV2.nodes.some((node) => node.id === project.id);

  const { items } = json(gh, [
    ...['project', 'item-list', String(project.number), '--owner', owner],
    ...['--format', 'json', '--limit', '1000'],
  ]);
  return {
    project,
    linked,
    items: items.map((item) => ({ id: item.id, url: item.content?.url, status: item.status })),
  };
}

export function applyProject(gh, owner, repo, state, actions, log) {
  let { project } = state;
  if (actions.some((action) => action.type === 'create-project')) {
    project = json(gh, [
      ...['project', 'create', '--owner', owner, '--title', PROJECT_TITLE, '--format', 'json'],
    ]);
    log(`created Project "${PROJECT_TITLE}"`);
  }
  const number = String(project.number);
  const itemIds = new Map(state.items.map((item) => [item.url, item.id]));
  let field;

  for (const action of actions) {
    if (action.type === 'link-project') {
      gh(['project', 'link', number, '--owner', owner, '--repo', repo]);
      log(`linked the Project to ${repo}`);
    } else if (action.type === 'add-item') {
      const item = json(gh, [
        ...['project', 'item-add', number, '--owner', owner],
        ...['--url', action.url, '--format', 'json'],
      ]);
      itemIds.set(action.url, item.id);
      log(`added ${action.id} to the Project`);
    } else if (action.type === 'set-status') {
      field ??= json(gh, [
        ...['project', 'field-list', number, '--owner', owner, '--format', 'json'],
      ]).fields.find((f) => f.name === 'Status');
      const option = field?.options?.find((o) => o.name === action.status);
      if (!option) {
        throw new Error(`The Project's "Status" field has no option "${action.status}"`);
      }
      gh([
        ...['project', 'item-edit', '--id', itemIds.get(action.url), '--project-id', project.id],
        ...['--field-id', field.id, '--single-select-option-id', option.id],
      ]);
      log(`set ${action.id} to ${action.status}`);
    }
  }
}

// --- Command line ------------------------------------------------------------

function describeIssue(action) {
  if (action.type === 'create') {
    return `create  ${action.title}${action.state === 'closed' ? ' (closed)' : ''}`;
  }
  const changes = Object.keys(action.patch)
    .filter((key) => key !== 'state_reason')
    .map((key) => (key === 'state' ? `state -> ${action.patch.state}` : key));
  return `update  #${action.number} ${action.id}: ${changes.join(', ')}`;
}

function describeProject(action) {
  switch (action.type) {
    case 'create-project':
      return `create Project "${PROJECT_TITLE}"`;
    case 'link-project':
      return 'link the Project to the repository';
    case 'add-item':
      return `add ${action.id} to the Project`;
    default:
      return `set ${action.id} to ${action.status}`;
  }
}

/** Returns the exit code: with `--check`, 1 when GitHub differs from the files. */
export function sync({ tickets, repo, mode, gh = runGh, log = console.log }) {
  const owner = repo.split('/')[0];
  const issues = listIssues(gh, repo);
  const { actions, orphans } = planIssues(tickets, issues, repo);

  log(`${tickets.length} tickets; ${actions.length} issue changes`);
  if (mode !== 'apply') for (const action of actions) log(`  ${describeIssue(action)}`);
  for (const issue of orphans) log(`no ticket file for issue #${issue.number} (left alone)`);

  const urls = new Map(
    [...matchIssues(issues).byTicket].map(([id, issue]) => [id, issue.html_url]),
  );
  if (mode === 'apply') {
    for (const [id, url] of applyIssues(gh, repo, actions, log)) urls.set(id, url);
  }

  let projectChanges = 0;
  try {
    const state = readProject(gh, owner, repo);
    const projectActions = planProject(tickets, urls, state);
    projectChanges = projectActions.length;
    log(`${projectChanges} Project changes`);
    if (mode === 'apply') applyProject(gh, owner, repo, state, projectActions, log);
    else for (const action of projectActions) log(`  ${describeProject(action)}`);
  } catch (error) {
    if (!(error instanceof MissingScopeError)) throw error;
    log(
      'Project skipped: the gh token has no "project" scope. Issues are still synced.\n' +
        'Run `gh auth refresh -s project`, then run the sync again.',
    );
  }

  if (mode === 'dry-run') log('Dry run: nothing was changed. Use --apply to make the changes.');
  return mode === 'check' && (actions.length || projectChanges) ? 1 : 0;
}

export function loadTickets(root) {
  const dir = join(root, TICKET_DIR);
  const files = Object.fromEntries(
    readdirSync(dir)
      .filter((name) => /^T\d+-.*\.md$/.test(name))
      .map((name) => [name, readFileSync(join(dir, name), 'utf8')]),
  );
  return parseTickets(readFileSync(join(dir, 'README.md'), 'utf8'), files);
}

function main(args) {
  const unknown = args.filter((arg) => arg !== '--apply' && arg !== '--check');
  if (unknown.length || args.length > 1) {
    console.error('Usage: node scripts/sync-tickets.mjs [--apply | --check]');
    return 2;
  }
  const root = fileURLToPath(new URL('..', import.meta.url));
  process.chdir(root);
  const tickets = loadTickets(root);
  const repo = json(runGh, ['repo', 'view', '--json', 'nameWithOwner']).nameWithOwner;
  return sync({ tickets, repo, mode: args[0]?.slice(2) ?? 'dry-run' });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    // 1 means drift, so failures use another code.
    process.exitCode = 2;
  }
}
