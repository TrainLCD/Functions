import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';

test('workerd posts each alert once and rejects redirects and HTTP failures', async () => {
  const worker = readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');
  const calls = [];
  let status = 204;
  const runtime = new Miniflare({
    cf: false,
    // Supported by the repository's pinned workerd.
    compatibilityDate: '2026-06-24',
    modules: [
      {
        type: 'ESModule',
        path: 'driver.mjs',
        contents: `
        import { memory, deliver, AlertLedger } from './worker.mjs';
        export { AlertLedger };
        export default { async fetch(request, env) {
          const status = Number(new URL(request.url).pathname.slice(1));
          const event = {outcome:'exceededMemory',scriptName:'TEST',eventTimestamp:status};
          const alert = {kind:'worker_error_increase',worker:'TEST',windowEnd:new Date(Date.now()+status).toISOString(),errors:5,previousErrors:0,requests:20,test:true};
          const results = await Promise.allSettled([memory([event],env),deliver([alert],env),deliver([alert],env)]);
          await deliver([alert],env); // The existing claim also suppresses retries after failure.
          return Response.json(results.map(r => r.status));
        }};
      `,
      },
      { type: 'ESModule', path: 'worker.mjs', contents: worker },
    ],
    bindings: {
      ORCA_WEBHOOK_URL: 'https://memory.invalid',
      ORCA_ERROR_WEBHOOK_URL: 'https://errors.invalid',
    },
    durableObjects: { LEDGER: { className: 'AlertLedger', useSQLite: true } },
    outboundService: async (request) => {
      const body = await request.json();
      calls.push({
        host: new URL(request.url).hostname,
        body,
        method: request.method,
      });
      return new Response(null, {
        status,
        headers: status === 302 ? { location: 'https://redirect.invalid' } : {},
      });
    },
  });
  try {
    for (const code of [204, 302, 503]) {
      status = code;
      calls.length = 0;
      const result = await runtime.dispatchFetch(`http://test.invalid/${code}`);
      const expected = code === 204 ? 'fulfilled' : 'rejected';
      const [memoryResult, ...deliveries] = await result.json();
      assert.equal(memoryResult, expected);
      assert.deepEqual(deliveries.sort(), [expected, 'fulfilled'].sort());
      assert.deepEqual(calls.map((c) => c.host).sort(), [
        'errors.invalid',
        'memory.invalid',
      ]);
      assert.ok(calls.every((c) => c.method === 'POST'));
      assert.equal(
        calls.find((c) => c.host === 'memory.invalid').body.Outcome,
        'exceededMemory'
      );
      assert.equal(
        calls.find((c) => c.host === 'errors.invalid').body.kind,
        'worker_error_increase'
      );
    }
  } finally {
    await runtime.dispose();
  }
});
