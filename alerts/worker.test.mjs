import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import handler, { AlertLedger, increases } from './worker.mjs';

const env = {
  MIN_ERRORS: '5',
  ERROR_MULTIPLIER: '2',
  ORCA_WEBHOOK_URL: 'https://memory.invalid',
  ORCA_ERROR_WEBHOOK_URL: 'https://errors.invalid',
};
const end = Date.UTC(2026, 11, 5, 6, 30);
const row = (errors) => ({
  dimensions: { scriptName: 'TEST-trainlcd-worker-dev' },
  sum: { errors, requests: 20 },
});
test('mixed tail batch only forwards the memory outcome and approved fields', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return new Response(null, { status: 204 });
  });
  let sent;
  handler.tail(
    ['exception', 'ok', 'exceededMemory', 'exceededCpu'].map((outcome) => ({
      outcome,
      scriptName: 'TEST-trainlcd-worker-dev',
      eventTimestamp: end,
      logs: ['private'],
    })),
    env,
    {
      waitUntil(p) {
        sent = p;
      },
    }
  );
  await sent;
  assert.deepEqual(calls, [
    [
      env.ORCA_WEBHOOK_URL,
      {
        Outcome: 'exceededMemory',
        ScriptName: 'TEST-trainlcd-worker-dev',
        EventTimestampMs: end,
      },
    ],
  ]);
});
test('consecutive observed windows, boundary thresholds, missing rows and nulls', () => {
  for (const [previous, current, expected] of [
    [0, 5, 1],
    [3, 6, 1],
    [3, 5, 0],
    [0, 4, 0],
    [null, 6, 0],
  ])
    assert.equal(
      increases([row(previous)], [row(current)], end, env).length,
      expected
    );
  assert.deepEqual(increases([], [row(5)], end, env), []);
});
test('duplicate scheduled deliveries post once through the ledger', async (t) => {
  const db = new DatabaseSync(':memory:');
  const ledger = new AlertLedger(
    {
      storage: {
        sql: {
          exec(sql, ...args) {
            return { rowsWritten: db.prepare(sql).run(...args).changes };
          },
        },
      },
    },
    env
  );
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === env.ORCA_ERROR_WEBHOOK_URL) {
      calls++;
      assert.deepEqual(
        JSON.parse(init.body),
        increases([row(0)], [row(5)], end, env)[0]
      );
      return new Response(null, { status: 204 });
    }
    return Response.json({
      data: {
        viewer: { accounts: [{ previous: [row(0)], current: [row(5)] }] },
      },
    });
  });
  const bindings = {
    ...env,
    LEDGER: {
      idFromName: (x) => x,
      get: () => ({
        fetch: (url, init) => ledger.fetch(new Request(url, init)),
      }),
    },
  };
  t.mock.method(Date, 'now', () => end);
  await Promise.all(
    [1, 2].map(() =>
      handler.scheduled({ scheduledTime: end + 240000 }, bindings)
    )
  );
  assert.equal(calls, 1);
  db.close();
});
