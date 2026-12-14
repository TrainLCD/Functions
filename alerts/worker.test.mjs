import assert from 'node:assert/strict';
import { test } from 'node:test';
import handler, { deliver, increases } from './worker.mjs';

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
test('scheduled sends observed increases to the ledger', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      data: {
        viewer: { accounts: [{ previous: [row(0)], current: [row(5)] }] },
      },
    })
  );
  const alerts = [];
  const bindings = {
    ...env,
    LEDGER: {
      idFromName: (name) => name,
      get: () => ({
        fetch: async (_url, init) => {
          alerts.push(JSON.parse(init.body));
          return new Response(null, { status: 204 });
        },
      }),
    },
  };
  await handler.scheduled({ scheduledTime: end + 240000 }, bindings);
  assert.deepEqual(alerts, increases([row(0)], [row(5)], end, env));
});

test('delivery attempts every worker before reporting failures', async () => {
  const attempts = [];
  const ledger = {
    fetch: async (_url, init) => {
      const { worker } = JSON.parse(init.body);
      attempts.push(worker);
      if (worker === 'A') throw new Error('Unavailable');
      return new Response(null, { status: worker === 'B' ? 503 : 204 });
    },
  };
  await assert.rejects(
    deliver(
      ['A', 'B', 'C'].map((worker) => ({ worker })),
      {
        LEDGER: { get: () => ledger, idFromName: (name) => name },
      }
    ),
    /Error notification failed/
  );
  assert.deepEqual(attempts, ['A', 'B', 'C']);
});

test('same-time OOMs use only their own unambiguous start record', async (t) => {
  const ids = [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
  ];
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  });
  const log = (id) => ({ message: [`stationapi.start ${id}`] });
  const base = {
    outcome: 'exceededMemory',
    scriptName: 'stationapi',
    eventTimestamp: end,
  };
  let sent;
  handler.tail(
    [
      { ...base, logs: [log(ids[0])] },
      { ...base, logs: [log(ids[1])] },
      base,
      { ...base, logs: ids.map(log) },
      { ...base, logs: [log('private')] },
      { ...base, scriptName: 'other', logs: [log(ids[0])] },
    ],
    env,
    {
      waitUntil(p) {
        sent = p;
      },
    }
  );
  await sent;
  assert.deepEqual(
    calls.map((p) => p.InvocationId),
    [...ids, undefined, undefined, undefined, undefined]
  );
  assert.ok(
    calls.every(
      (p) => p.Outcome === 'exceededMemory' && p.EventTimestampMs === end
    )
  );
});
