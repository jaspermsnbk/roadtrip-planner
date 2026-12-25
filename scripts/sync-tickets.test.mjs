import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MissingScopeError,
  issueBody,
  loadTickets,
  neutralizeMentions,
  parseStatusTable,
  parseTickets,
  planIssues,
  planProject,
  sync,
} from './sync-tickets.mjs';

const repo = 'me/app';
const table = `
| Ticket | Title | Spec | Depends on | Status |
|---|---|---|---|---|
| T01 | Foundation | stack | - | done |
| T02 | Store | F19 | T01 | in progress |
`;
const files = {
  'T02-store.md': '# T02 Store\n- Uses @angular/core.\n',
  'T01-foundation.md': '# T01 Foundation\nSet up.\n',
  'README.md': table,
};
const tickets = parseTickets(table, files);

const issue = (number, ticket, extra = {}) => ({
  number,
  title: `${ticket.id}: ${ticket.title}`,
  body: issueBody(ticket, repo),
  state: ticket.status === 'done' ? 'closed' : 'open',
  author_association: 'OWNER',
  html_url: `https://github.com/${repo}/issues/${number}`,
  ...extra,
});

describe('parsing', () => {
  it('reads the status table', () => {
    assert.deepEqual(parseStatusTable(table).get('T02'), {
      id: 'T02',
      title: 'Store',
      spec: 'F19',
      dependsOn: 'T01',
      status: 'in progress',
    });
  });

  it('rejects an unknown status and a repeated row', () => {
    assert.throws(() => parseStatusTable('| T01 | A | s | - | doing |'), /unknown status/);
    const row = '| T01 | A | s | - | todo |';
    assert.throws(() => parseStatusTable(`${row}\n${row}`), /twice/);
  });

  it('orders tickets by number and drops the heading', () => {
    assert.deepEqual(
      tickets.map((t) => [t.id, t.text]),
      [
        ['T01', 'Set up.'],
        ['T02', '- Uses @angular/core.'],
      ],
    );
  });

  it('rejects a file without a row and a row without a file', () => {
    assert.throws(() => parseTickets(table, { ...files, 'T03-x.md': '# x' }), /no row/);
    assert.throws(() => parseTickets(table, { 'T01-a.md': '# a' }), /No ticket file for: T02/);
  });

  it('reads the tickets of this repository', () => {
    const real = loadTickets(fileURLToPath(new URL('..', import.meta.url)));
    assert.ok(real.length >= 30);
  });
});

describe('mentions', () => {
  it('puts bare names in backticks', () => {
    assert.equal(
      neutralizeMentions('ask @someone, then (@org/team). Use @angular/core.'),
      'ask `@someone`, then (`@org/team`). Use `@angular/core`.',
    );
  });

  it('leaves code and email addresses alone', () => {
    const text = 'a `@one` b ``x ` @two`` me@example.com\n```\n@three\n```\n';
    assert.equal(neutralizeMentions(text), text);
    assert.equal(neutralizeMentions('`a` @four `b`'), '`a` `@four` `b`');
  });
});

describe('issues', () => {
  it('creates an issue per ticket, closing done ones', () => {
    const { actions } = planIssues(tickets, [], repo);
    assert.deepEqual(
      actions.map((a) => [a.type, a.title, a.state]),
      [
        ['create', 'T01: Foundation', 'closed'],
        ['create', 'T02: Store', 'open'],
      ],
    );
    assert.match(actions[1].body, /^<!-- ticket: T02 -->\n- Uses `@angular\/core`\./);
    assert.match(actions[1].body, /Depends on: T01/);
    assert.match(actions[1].body, /blob\/main\/spec\/tickets\/T02-store\.md/);
  });

  it('plans nothing when GitHub matches, whatever the line endings', () => {
    const issues = tickets.map((t, i) => issue(i + 5, t));
    issues[0].body = issues[0].body.replace(/\n/g, '\r\n');
    assert.deepEqual(planIssues(tickets, issues, repo), { actions: [], orphans: [] });
  });

  it('updates only what differs', () => {
    const issues = [issue(5, tickets[0], { state: 'open' }), issue(6, tickets[1], { title: 'x' })];
    assert.deepEqual(
      planIssues(tickets, issues, repo).actions.map((a) => [a.number, a.patch]),
      [
        [5, { state: 'closed', state_reason: 'completed' }],
        [6, { title: 'T02: Store' }],
      ],
    );
  });

  it('reports other issues and ignores a marker from an outsider or a pull request', () => {
    const issues = [
      issue(1, tickets[0], { author_association: 'NONE' }),
      issue(2, tickets[0]),
      issue(3, tickets[1], { pull_request: {} }),
      issue(4, tickets[0]),
      { number: 9, body: null, title: 'bug', state: 'open', author_association: 'NONE' },
    ];
    const { actions, orphans } = planIssues(tickets, issues, repo);
    assert.deepEqual(
      actions.map((a) => [a.type, a.id]),
      [['create', 'T02']],
    );
    assert.deepEqual(
      orphans.map((i) => i.number),
      [1, 4, 9],
    );
  });
});

describe('Project', () => {
  const urls = new Map([
    ['T01', 'u1'],
    ['T02', 'u2'],
  ]);

  it('creates, links and fills a missing Project', () => {
    const actions = planProject(tickets, urls, { project: null, linked: false, items: [] });
    assert.deepEqual(
      actions.map((a) => [a.type, a.id, a.status]),
      [
        ['create-project', undefined, undefined],
        ['link-project', undefined, undefined],
        ['add-item', 'T01', undefined],
        ['set-status', 'T01', 'Done'],
        ['add-item', 'T02', undefined],
        ['set-status', 'T02', 'In Progress'],
      ],
    );
  });

  it('changes only the statuses that differ', () => {
    const state = {
      project: { id: 'P', number: 1 },
      linked: true,
      items: [
        { id: 'a', url: 'u1', status: 'Done' },
        { id: 'b', url: 'u2', status: 'Todo' },
      ],
    };
    assert.deepEqual(planProject(tickets, urls, state), [
      { type: 'set-status', id: 'T02', url: 'u2', status: 'In Progress' },
    ]);
  });
});

/** A stand-in for `gh` that keeps issues and one Project in memory. */
function fakeGh({ scope = true } = {}) {
  const issues = [];
  let project = null;
  let linked = false;
  const items = [];
  const writes = [];
  const options = ['Todo', 'In Progress', 'Done'].map((name) => ({ id: `o-${name}`, name }));
  const flag = (args, name) => args[args.indexOf(name) + 1];

  const gh = (args, input) => {
    const [command, sub] = args;
    if (command === 'api' && sub === '--paginate') return JSON.stringify([issues]);
    if (command === 'api' && sub === 'graphql') {
      const nodes = linked ? [{ id: project.id }] : [];
      return JSON.stringify({ data: { repository: { projectsV2: { nodes } } } });
    }
    if (command === 'api') {
      const [, , method, path] = args;
      const data = JSON.parse(input);
      writes.push(method);
      if (method === 'POST') {
        const number = issues.length + 1;
        const created = {
          ...data,
          number,
          state: 'open',
          author_association: 'OWNER',
          html_url: `https://github.com/${repo}/issues/${number}`,
        };
        issues.push(created);
        return JSON.stringify(created);
      }
      return JSON.stringify(Object.assign(issues[Number(path.split('/').pop()) - 1], data));
    }
    if (!scope) throw new MissingScopeError('missing required scopes [read:project]');
    if (sub === 'list') return JSON.stringify({ projects: project ? [project] : [] });
    if (sub === 'item-list') return JSON.stringify({ items });
    if (sub === 'field-list') {
      return JSON.stringify({ fields: [{ id: 'status', name: 'Status', options }] });
    }
    writes.push(sub);
    if (sub === 'create') {
      project = { id: 'P', number: 3, title: flag(args, '--title') };
      return JSON.stringify(project);
    }
    if (sub === 'link') linked = true;
    if (sub === 'item-add') {
      const item = { id: `i${items.length}`, content: { url: flag(args, '--url') } };
      items.push(item);
      return JSON.stringify(item);
    }
    if (sub === 'item-edit') {
      const item = items.find((i) => i.id === flag(args, '--id'));
      const option = flag(args, '--single-select-option-id');
      item.status = options.find((o) => o.id === option).name;
    }
    return '';
  };
  return { gh, issues, items, writes };
}

describe('sync', () => {
  const run = (fake, mode) => {
    const lines = [];
    const code = sync({ tickets, repo, mode, gh: fake.gh, log: (l) => lines.push(l) });
    return { code, output: lines.join('\n') };
  };

  it('writes nothing in a dry run or a check, and --check reports drift', () => {
    const fake = fakeGh();
    assert.equal(run(fake, 'dry-run').code, 0);
    assert.equal(run(fake, 'check').code, 1);
    assert.deepEqual(fake.writes, []);
  });

  it('applies issues and Project, and a second run finds nothing', () => {
    const fake = fakeGh();
    run(fake, 'apply');
    assert.deepEqual(
      fake.issues.map((i) => i.state),
      ['closed', 'open'],
    );
    assert.deepEqual(
      fake.items.map((i) => i.status),
      ['Done', 'In Progress'],
    );
    fake.writes.length = 0;
    assert.equal(run(fake, 'check').code, 0);
    run(fake, 'apply');
    assert.deepEqual(fake.writes, []);
  });

  it('syncs issues and says the Project was skipped without the scope', () => {
    const fake = fakeGh({ scope: false });
    const { output } = run(fake, 'apply');
    assert.equal(fake.issues.length, 2);
    assert.match(output, /Project skipped/);
    assert.equal(run(fake, 'check').code, 0);
  });
});
