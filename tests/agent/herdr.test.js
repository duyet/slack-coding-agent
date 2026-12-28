import assert from 'node:assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { createHerdrClient } from '../../agent/herdr.js';

describe('createHerdrClient', () => {
  let base;
  let repo;
  let calls;
  let run;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), 'herdr-test-')));
    repo = path.join(base, 'repo');
    mkdirSync(path.join(repo, 'sub'), { recursive: true });
    mkdirSync(path.join(base, 'private'));
    calls = [];
    const agents = [
      {
        pane_id: 'w1:p1',
        agent: 'claude',
        agent_status: 'idle',
        cwd: path.join(repo, 'sub'),
        terminal_title_stripped: 'fix',
      },
      { pane_id: 'w2:p1', agent: 'codex', agent_status: 'working', cwd: path.join(base, 'private') },
    ];
    run = async (args) => {
      calls.push(args);
      return args[1] === 'list' ? JSON.stringify({ result: { agents } }) : 'output';
    };
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('lists only agents working inside a configured workspace', async () => {
    const agents = await createHerdrClient(run, [repo]).listAgents();
    assert.deepStrictEqual(agents, [
      { paneId: 'w1:p1', agent: 'claude', status: 'idle', cwd: path.join(repo, 'sub'), title: 'fix' },
    ]);
  });

  it('reads and prompts visible agents, capping the line count', async () => {
    const herdr = createHerdrClient(run, [repo]);
    await herdr.readAgent('w1:p1', 10_000);
    await herdr.promptAgent('w1:p1', 'run the tests');
    assert.deepStrictEqual(calls.at(-3), ['agent', 'read', 'w1:p1', '--lines', '400', '--format', 'text']);
    assert.deepStrictEqual(calls.at(-1), ['agent', 'prompt', 'w1:p1', 'run the tests']);
  });

  it('refuses agents outside the workspaces so Slack users cannot reach other panes', async () => {
    const herdr = createHerdrClient(run, [repo]);
    await assert.rejects(herdr.readAgent('w2:p1'), /No herdr agent/);
    await assert.rejects(herdr.promptAgent('w2:p1', 'rm -rf'), /No herdr agent/);
    assert.ok(calls.every((args) => args[1] === 'list'));
  });
});

describe('herdr worktree agents', () => {
  let base;
  let repo;
  let worktrees;
  let calls;
  let options;
  let failOn;
  let agents;
  let run;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), 'herdr-worktree-test-')));
    repo = path.join(base, 'repo');
    worktrees = path.join(base, 'worktrees');
    mkdirSync(repo);
    mkdirSync(path.join(worktrees, 'repo', 'bot-fix'), { recursive: true });
    mkdirSync(path.join(worktrees, 'repo', 'mine'), { recursive: true });
    calls = [];
    options = [];
    failOn = undefined;
    agents = [
      {
        pane_id: 'w7:p1',
        agent: 'claude',
        agent_status: 'idle',
        name: 'bot-fix',
        cwd: path.join(worktrees, 'repo', 'bot-fix'),
      },
      {
        pane_id: 'w8:p1',
        agent: 'claude',
        agent_status: 'idle',
        name: 'mine',
        cwd: path.join(worktrees, 'repo', 'mine'),
      },
      { pane_id: 'w9:p1', agent: 'claude', agent_status: 'idle', name: 'bot-outside', cwd: repo },
    ];
    run = async (args, opts) => {
      calls.push(args);
      options.push(opts);
      if (failOn && args.join(' ').startsWith(failOn)) throw new Error(`${failOn} failed`);
      if (args[0] === 'worktree' && args[1] === 'create') {
        const label = args[args.indexOf('--label') + 1];
        const branch = args[args.indexOf('--branch') + 1];
        return JSON.stringify({
          result: {
            type: 'worktree_created',
            root_pane: { pane_id: 'w5:p1' },
            workspace: { workspace_id: 'w5', label },
            worktree: { branch, path: path.join(worktrees, 'repo', label) },
          },
        });
      }
      if (args[0] === 'agent' && args[1] === 'list') return JSON.stringify({ result: { agents } });
      return '{}';
    };
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('creates the worktree, starts the agent in its pane, then submits the task', async () => {
    const herdr = createHerdrClient(run, [repo, worktrees], worktrees);
    const spawned = await herdr.spawnAgent({
      repo,
      task: 'fix the login redirect',
      slug: 'Fix Login Redirect!',
      kind: 'claude',
      args: ['--model', 'opus'],
    });

    const [create, start, prompt] = calls;
    const label = create[create.indexOf('--label') + 1];
    assert.match(label, /^bot-fix-login-redirect-[a-z0-9]+$/);
    assert.deepStrictEqual(create, [
      'worktree',
      'create',
      '--cwd',
      repo,
      '--branch',
      `bot/${label.slice('bot-'.length)}`,
      '--label',
      label,
      '--no-focus',
    ]);
    assert.deepStrictEqual(start, [
      'agent',
      'start',
      label,
      '--kind',
      'claude',
      '--pane',
      'w5:p1',
      '--timeout',
      '60000',
      '--',
      '--model',
      'opus',
    ]);
    assert.ok(options[1].timeoutMs > 60_000);
    assert.deepStrictEqual(prompt, ['agent', 'prompt', 'w5:p1', 'fix the login redirect']);
    assert.strictEqual(calls.length, 3);
    assert.deepStrictEqual(spawned, {
      paneId: 'w5:p1',
      workspaceId: 'w5',
      branch: `bot/${label.slice('bot-'.length)}`,
      path: path.join(worktrees, 'repo', label),
    });
  });

  it('keeps worktree labels unique, short and safe for any slug', async () => {
    const herdr = createHerdrClient(run, [repo, worktrees], worktrees);
    await herdr.spawnAgent({ repo, task: 't', slug: `../${'x'.repeat(100)}` });
    const label = calls[0][calls[0].indexOf('--label') + 1];
    assert.match(label, /^bot-x{40}-[a-z0-9]+$/);
    assert.ok(!calls[1].includes('--'));
  });

  it('rejects repos outside the workspaces and inside the worktrees folder without running herdr', async () => {
    const herdr = createHerdrClient(run, [repo, worktrees], worktrees);
    await assert.rejects(herdr.spawnAgent({ repo: base, task: 't', slug: 's' }), /not inside a configured workspace/);
    await assert.rejects(
      herdr.spawnAgent({ repo: path.join(worktrees, 'repo', 'mine'), task: 't', slug: 's' }),
      /not inside a configured workspace/,
    );
    assert.deepStrictEqual(calls, []);
  });

  it('removes the worktree again when the agent fails to start or take the task', async () => {
    const herdr = createHerdrClient(run, [repo, worktrees], worktrees);
    for (const step of ['agent start', 'agent prompt']) {
      calls.length = 0;
      failOn = step;
      await assert.rejects(herdr.spawnAgent({ repo, task: 't', slug: 's' }), new RegExp(`${step} failed`));
      assert.deepStrictEqual(calls.at(-1), ['worktree', 'remove', '--workspace', 'w5', '--force']);
    }
  });

  it('waits for the new pane to reach its shell before starting the agent', async () => {
    let busy = 2;
    const waits = [];
    const slowPane = async (args, opts) => {
      if (args[0] === 'agent' && args[1] === 'start' && busy-- > 0) {
        throw Object.assign(new Error('Command failed'), { stderr: '{"error":{"code":"agent_pane_busy"}}' });
      }
      return run(args, opts);
    };
    const herdr = createHerdrClient(slowPane, [repo, worktrees], worktrees, { wait: async (ms) => waits.push(ms) });
    const spawned = await herdr.spawnAgent({ repo, task: 't', slug: 's' });
    assert.strictEqual(waits.length, 2, 'retried while the pane was busy');
    assert.ok(spawned.paneId, 'spawn succeeded once the shell was ready');
    assert.ok(!calls.some((c) => c[0] === 'worktree' && c[1] === 'remove'), 'did not tear down a healthy worktree');
  });

  it('gives up on a pane that never becomes ready and removes the worktree', async () => {
    const neverReady = async (args, opts) => {
      if (args[0] === 'agent' && args[1] === 'start') {
        throw Object.assign(new Error('Command failed'), { stderr: '{"error":{"code":"agent_pane_busy"}}' });
      }
      return run(args, opts);
    };
    const herdr = createHerdrClient(neverReady, [repo, worktrees], worktrees, { wait: async () => {} });
    await assert.rejects(herdr.spawnAgent({ repo, task: 't', slug: 's' }));
    assert.strictEqual(calls.at(-1)[1], 'remove');
  });

  it('reports both failures when the cleanup also fails', async () => {
    const failing = async (args, opts) => {
      if (args[0] === 'worktree' && args[1] === 'remove') throw new Error('remove failed');
      return run(args, opts);
    };
    failOn = 'agent start';
    await assert.rejects(
      createHerdrClient(failing, [repo, worktrees], worktrees).spawnAgent({ repo, task: 't', slug: 's' }),
      /agent start failed.*remove failed/,
    );
  });

  it('removes the workspace of a bot-spawned agent and never touches the git branch', async () => {
    const herdr = createHerdrClient(run, [repo, worktrees], worktrees);
    await herdr.removeWorktree('w7:p1');
    assert.deepStrictEqual(calls.at(-1), ['worktree', 'remove', '--workspace', 'w7', '--force']);
    assert.ok(calls.every((args) => args[0] === 'agent' || args[0] === 'worktree'));
    assert.ok(calls.every((args) => !args.includes('branch') && !args.includes('-D')));
  });

  it('refuses to remove agents that are not bot-spawned worktrees', async () => {
    const herdr = createHerdrClient(run, [repo, worktrees], worktrees);
    await assert.rejects(herdr.removeWorktree('w8:p1'), /not a bot-spawned worktree/);
    await assert.rejects(herdr.removeWorktree('w9:p1'), /not a bot-spawned worktree/);
    await assert.rejects(herdr.removeWorktree('w1:p1'), /No herdr agent/);
    assert.ok(calls.every((args) => args[1] === 'list'));
  });

  it('lists spawned agents only when the worktrees folder is a root', async () => {
    const withWorktrees = await createHerdrClient(run, [repo, worktrees], worktrees).listAgents();
    assert.deepStrictEqual(
      withWorktrees.map((agent) => agent.paneId),
      ['w7:p1', 'w8:p1', 'w9:p1'],
    );
    const without = await createHerdrClient(run, [repo]).listAgents();
    assert.deepStrictEqual(
      without.map((agent) => agent.paneId),
      ['w9:p1'],
    );
  });
});
