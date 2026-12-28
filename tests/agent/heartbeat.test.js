import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { heartbeatFile, startHeartbeat } from '../../agent/heartbeat.js';

describe('startHeartbeat', () => {
  let socket;
  let writes;
  let errors;
  let stop;

  beforeEach(() => {
    mock.timers.enable({ apis: ['setInterval'] });
    socket = new EventEmitter();
    writes = [];
    errors = [];
    stop = undefined;
  });

  afterEach(() => {
    stop?.();
    mock.timers.reset();
  });

  const start = (overrides = {}) => {
    stop = startHeartbeat({
      socket,
      file: 'heartbeat',
      intervalMs: 1000,
      now: () => Date.parse('2026-10-29T10:00:00Z'),
      write: (file, content) => writes.push({ file, content }),
      onError: (e) => errors.push(e),
      ...overrides,
    });
  };

  it('stays silent until the socket connects', () => {
    start();

    mock.timers.tick(5000);

    assert.strictEqual(writes.length, 0);
  });

  it('writes the current ISO time as soon as the socket connects', () => {
    start();

    socket.emit('connected');

    assert.deepStrictEqual(writes, [{ file: 'heartbeat', content: '2026-10-29T10:00:00.000Z' }]);
  });

  it('keeps writing on every tick while connected', () => {
    start();
    socket.emit('connected');

    mock.timers.tick(3000);

    assert.strictEqual(writes.length, 4);
  });

  it('stops writing once the socket disconnects', () => {
    start();
    socket.emit('connected');
    socket.emit('disconnected');
    writes.length = 0;

    mock.timers.tick(5000);

    assert.strictEqual(writes.length, 0);
  });

  it('resumes after the socket reconnects', () => {
    start();
    socket.emit('connected');
    socket.emit('disconnected');
    writes.length = 0;

    socket.emit('connected');
    mock.timers.tick(2000);

    assert.strictEqual(writes.length, 3);
  });

  it('reports a failed write and keeps beating', () => {
    const failure = new Error('disk full');
    let fail = true;
    start({
      write: (file, content) => {
        if (fail) throw failure;
        writes.push({ file, content });
      },
    });

    socket.emit('connected');
    fail = false;
    mock.timers.tick(2000);

    assert.deepStrictEqual(errors, [failure]);
    assert.strictEqual(writes.length, 2);
  });

  it('stops writing after stop()', () => {
    start();
    socket.emit('connected');
    writes.length = 0;

    stop();
    mock.timers.tick(5000);
    socket.emit('connected');

    assert.strictEqual(writes.length, 0);
  });
});

describe('startHeartbeat with the real writer', () => {
  let dir;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'heartbeat-test-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('leaves only a file holding a parseable time', () => {
    const socket = new EventEmitter();
    const file = path.join(dir, 'heartbeat');
    const stop = startHeartbeat({ socket, file });

    socket.emit('connected');
    stop();

    assert.deepStrictEqual(readdirSync(dir), ['heartbeat']);
    assert.ok(!Number.isNaN(Date.parse(readFileSync(file, 'utf8'))));
  });
});

describe('heartbeatFile', () => {
  it('sits next to the config file', () => {
    const previous = process.env.AGENT_CONFIG;
    process.env.AGENT_CONFIG = '/srv/agent/config.json';
    try {
      assert.strictEqual(heartbeatFile(), '/srv/agent/heartbeat');
    } finally {
      if (previous === undefined) delete process.env.AGENT_CONFIG;
      else process.env.AGENT_CONFIG = previous;
    }
  });
});
