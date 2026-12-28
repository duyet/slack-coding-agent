import assert from 'node:assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createRexClient } from '../../agent/rex.js';

const SHELL_FLAVOR = 'com.superlogical.terminal.shell';

describe('createRexClient', () => {
  let base;
  let repo;
  let worktrees;
  let sessions;
  let calls;
  let gitCalls;
  let events;
  let failOn;
  let screen;

  /** @param {string} program @param {string} cwd */
  const running = (program, cwd) => ({ foreground: { name: '1.2.3', argv0: program, cwd }, last_exit: null });

  const run = async (args) => {
    calls.push(args);
    events.push(`rex ${args[0]}`);
    if (failOn === `rex ${args[0]}`) throw new Error(`${failOn} failed`);
    if (args[0] === 'ls') {
      return JSON.stringify({ sessions: sessions.map(({ id, label }) => ({ session_id: id, label })) });
    }
    if (args[0] === 'block' && args[1] === 'ls') {
      const { blocks } = sessions.find(({ id }) => id === args[3]);
      return JSON.stringify({ blocks: blocks.map(({ id, flavor = SHELL_FLAVOR }) => ({ block_id: id, flavor })) });
    }
    if (args[0] === 'block') {
      const block = sessions.flatMap(({ blocks }) => blocks).find(({ id }) => id === args[5]);
      if (args[6] === 'process') return JSON.stringify(block.process);
      if (args[6] === 'program_status') return JSON.stringify({ records: block.records ?? [] });
      return JSON.stringify(block.title ? { title: block.title } : {});
    }
    if (args[0] === 'capture') return screen;
    if (args[0] === 'new') return JSON.stringify({ session_id: 's-new', initial_windows: [{ block_ids: ['b-new'] }] });
    return '';
  };

  const git = async (args) => {
    gitCalls.push(args);
    events.push(`git ${args.slice(2, 4).join(' ')}`);
    if (failOn === `git ${args.slice(2, 4).join(' ')}`) throw new Error(`${failOn} failed`);
    return args.includes('rev-parse') ? `${path.join(repo, '.git')}\n` : '';
  };

  const client = (options = {}) =>
    createRexClient(run, [repo, worktrees], worktrees, { git, wait: async () => {}, ...options });

  const typed = () => calls.filter((args) => args[0] === 'api' || args[0] === 'send-key');

  beforeEach(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), 'rex-test-')));
    repo = path.join(base, 'repo');
    worktrees = path.join(base, 'worktrees');
    mkdirSync(path.join(repo, 'sub'), { recursive: true });
    mkdirSync(path.join(worktrees, 'bot-dead'), { recursive: true });
    calls = [];
    gitCalls = [];
    events = [];
    failOn = undefined;
    screen = '';
    sessions = [
      {
        id: 's1',
        label: 'mine',
        blocks: [
          {
            id: 'b-claude',
            process: running('claude', path.join(repo, 'sub')),
            records: [{ id: 'task', state: 'working' }, { state: 'idle' }],
            title: 'fix',
          },
          { id: 'b-shell', process: running('-zsh', repo) },
          { id: 'b-editor', process: running('vim', repo) },
          { id: 'b-outside', process: running('claude', base) },
          { id: 'b-web', flavor: 'com.example.browser', process: running('claude', repo) },
          { id: 'b-ended', process: { last_exit: { exit_code: 0 } } },
        ],
      },
      {
        id: 's2',
        label: 'bot-fix',
        blocks: [{ id: 'b-bot', process: running('claude', path.join(worktrees, 'bot-fix')) }],
      },
      { id: 's3', label: 'bot-dead', blocks: [{ id: 'b-dead', process: { last_exit: { exit_code: 1 } } }] },
    ];
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('lists coding agents inside the workspaces and exited bot agents, never shells or other programs', async () => {
    assert.deepStrictEqual(await client().listAgents(), [
      { paneId: 'b-claude', agent: 'claude', status: 'idle', cwd: path.join(repo, 'sub'), title: 'fix' },
      { paneId: 'b-bot', agent: 'claude', status: 'unknown', cwd: path.join(worktrees, 'bot-fix'), title: '' },
      { paneId: 'b-dead', agent: 'claude', status: 'exited', cwd: path.join(worktrees, 'bot-dead'), title: '' },
    ]);
  });

  it('ignores an exited pane of a bot-named session that has no worktree', async () => {
    const ended = { id: 'b-other', process: { last_exit: { exit_code: 0 } } };
    sessions = [{ id: 's9', label: 'bot-tests', blocks: [ended] }];
    assert.deepStrictEqual(await client().listAgents(), []);
    await assert.rejects(client().readAgent('b-other'), /No rex agent/);
  });

  it('recognises the configured spawn kind and an agent known only by its invoked path', async () => {
    sessions = [
      {
        id: 's1',
        label: 'mine',
        blocks: [
          { id: 'b-custom', process: running('my-agent', repo) },
          { id: 'b-path', process: { foreground: { argv0: 'node', invoked_path: '/usr/local/bin/codex', cwd: repo } } },
        ],
      },
    ];
    const agents = await client({ kind: 'my-agent' }).listAgents();
    assert.deepStrictEqual(
      agents.map(({ paneId, agent }) => [paneId, agent]),
      [
        ['b-custom', 'my-agent'],
        ['b-path', 'codex'],
      ],
    );
  });

  it('keeps listing the other agents when one pane cannot be inspected', async () => {
    const warn = mock.method(console, 'warn', () => {});
    sessions[0].blocks.unshift({ id: 'b-gone', process: undefined });
    const agents = await client().listAgents();
    warn.mock.restore();
    assert.strictEqual(agents.length, 3);
    assert.strictEqual(warn.mock.callCount(), 1);
  });

  it('refuses to read or prompt anything that is not a listed agent', async () => {
    for (const pane of ['b-shell', 'b-editor', 'b-outside', 'b-ended', 'b-missing']) {
      await assert.rejects(client().readAgent(pane), /No rex agent/);
      await assert.rejects(client().promptAgent(pane, 'rm -rf .'), /No rex agent/);
    }
    assert.deepStrictEqual(typed(), []);
    assert.ok(calls.every((args) => args[0] !== 'capture'));
  });

  it('reads the last lines of a pane with long blank runs collapsed', async () => {
    screen = `old\nfirst\n${'   \n'.repeat(50)}second\nthird\n\n\n`;
    assert.strictEqual(await client().readAgent('b-claude', 4), 'first\n\nsecond\nthird');
    screen = Array.from({ length: 1000 }, (_, index) => `line ${index}`).join('\n');
    assert.strictEqual((await client().readAgent('b-claude', 10_000)).split('\n').length, 400);
  });

  it('reads the output of an exited bot agent', async () => {
    screen = 'error: bad flag\n';
    assert.strictEqual(await client().readAgent('b-dead'), 'error: bad flag');
  });

  it('pastes the prompt without control characters and then presses enter', async () => {
    const waits = [];
    await client({ wait: async (ms) => waits.push([ms, typed().length]) }).promptAgent(
      'b-claude',
      'one\r\n\ttwo\u001b[201~\u0003 three\u009b',
    );
    const [paste, enter] = typed();
    assert.deepStrictEqual(paste.slice(0, 5), ['api', 'call', '-s', 'b-claude', 'block.event']);
    assert.deepStrictEqual(JSON.parse(paste[5]), {
      block_id: 'b-claude',
      event: { type: 'paste', payload: { text: 'one\n\ttwo[201~ three' } },
    });
    assert.deepStrictEqual(enter, ['send-key', '-s', 'b-claude', '-b', 'b-claude', 'enter']);
    assert.deepStrictEqual(waits, [[500, 1]]);
  });

  it('never types into a blocked or exited agent', async () => {
    sessions[0].blocks[0].records = [{ state: 'blocked' }];
    await assert.rejects(client().promptAgent('b-claude', 'yes'), /blocked/);
    await assert.rejects(client().promptAgent('b-dead', 'yes'), /exited/);
    assert.deepStrictEqual(typed(), []);
  });

  it('does not press enter when the pane stops being a ready agent after the paste', async () => {
    const block = sessions[0].blocks[0];
    const ready = { ...block };
    for (const change of [{ records: [{ state: 'blocked' }] }, { process: running('-zsh', repo) }]) {
      Object.assign(block, ready);
      calls.length = 0;
      await assert.rejects(client({ wait: async () => Object.assign(block, change) }).promptAgent('b-claude', 'go'));
      assert.strictEqual(typed().length, 1);
      assert.strictEqual(typed()[0][0], 'api');
    }
  });

  it('spawns an agent in a new worktree and passes the task as one literal argument', async () => {
    const task = 'fix $(whoami) and "quotes"\nthen test';
    const spawned = await client().spawnAgent({ repo, task, slug: 'Fix Login!', args: ['--model', 'opus'] });
    const label = path.basename(spawned.path);
    assert.match(label, /^bot-fix-login-[a-z0-9]+$/);
    const branch = `bot/${label.slice('bot-'.length)}`;
    assert.deepStrictEqual(gitCalls, [['-C', repo, 'worktree', 'add', '-b', branch, path.join(worktrees, label)]]);
    assert.deepStrictEqual(calls, [
      ['new', label, '-c', spawned.path, '--keep-open', '--json', '--', 'claude', '--model', 'opus', task],
    ]);
    assert.deepStrictEqual(spawned, {
      paneId: 'b-new',
      workspaceId: 's-new',
      branch,
      path: path.join(worktrees, label),
    });
  });

  it('rejects bad repos, kinds and tasks before touching git or rex', async () => {
    const request = { repo, task: 't', slug: 's' };
    await assert.rejects(client().spawnAgent({ ...request, repo: base }), /not inside a configured workspace/);
    await assert.rejects(
      client().spawnAgent({ ...request, repo: path.join(worktrees, 'bot-fix') }),
      /not inside a configured workspace/,
    );
    await assert.rejects(client().spawnAgent({ ...request, kind: '--shell=none' }), /dash/);
    await assert.rejects(client().spawnAgent({ ...request, task: '--dangerously-skip-permissions' }), /dash/);
    assert.deepStrictEqual([...calls, ...gitCalls], []);
  });

  it('removes the new worktree when rex cannot start the session', async () => {
    failOn = 'rex new';
    await assert.rejects(client().spawnAgent({ repo, task: 't', slug: 's' }), /rex new failed/);
    const worktree = gitCalls[0].at(-1);
    assert.deepStrictEqual(gitCalls.at(-1), ['-C', repo, 'worktree', 'remove', '--force', worktree]);
  });

  it('reports both failures when removing the worktree fails too', async () => {
    failOn = 'rex new';
    const failingGit = async (args) => {
      if (args.includes('remove')) throw new Error('remove failed');
      return git(args);
    };
    await assert.rejects(
      client({ git: failingGit }).spawnAgent({ repo, task: 't', slug: 's' }),
      /rex new failed.*remove failed/,
    );
  });

  it('ends the session, then removes the worktree through the main repo and keeps the branch', async () => {
    for (const [pane, session, label] of [
      ['b-bot', 's2', 'bot-fix'],
      ['b-dead', 's3', 'bot-dead'],
    ]) {
      calls.length = 0;
      gitCalls.length = 0;
      events.length = 0;
      await client().removeWorktree(pane);
      assert.deepStrictEqual(calls.at(-1), ['kill', session]);
      assert.deepStrictEqual(gitCalls.at(-1), [
        '-C',
        path.join(repo, '.git'),
        'worktree',
        'remove',
        '--force',
        path.join(worktrees, label),
      ]);
      assert.ok(events.indexOf('rex kill') < events.indexOf('git worktree remove'));
      assert.ok(gitCalls.every((args) => !args.includes('branch')));
    }
  });

  it('refuses to remove agents that are not bot-spawned worktrees', async () => {
    sessions[1].blocks[0].process = running('claude', repo);
    sessions[0].blocks[0].process = running('claude', path.join(worktrees, 'mine'));
    await assert.rejects(client().removeWorktree('b-bot'), /not a bot-spawned worktree/);
    await assert.rejects(client().removeWorktree('b-claude'), /not a bot-spawned worktree/);
    await assert.rejects(client().removeWorktree('b-shell'), /No rex agent/);
    assert.ok(calls.every((args) => args[0] !== 'kill'));
    assert.deepStrictEqual(gitCalls, []);
  });
});
