const interval = 15 * 60 * 1000;

async function post(kind, url, payload) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    console.error({ kind, failure: 'webhook_fetch' });
    throw new Error('Webhook delivery failed');
  }
  if (!response.ok) {
    console.error({ kind, failure: 'webhook_http', status: response.status });
    throw new Error(`Webhook HTTP ${response.status}`);
  }
}

// Tail scopes logs to one invocation, even when a batch mixes simultaneous requests.
function stationInvocation(event) {
  if (!['stationapi', 'stationapi-stg'].includes(event.scriptName)) return {};
  let invocationId;
  for (const log of Array.isArray(event.logs) ? event.logs : []) {
    const args = log?.message;
    if (
      !Array.isArray(args) ||
      args.length !== 1 ||
      typeof args[0] !== 'string'
    )
      continue;
    const match =
      /^stationapi\.start ([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(
        args[0]
      );
    if (!match) continue;
    if (invocationId && invocationId !== match[1]) return {};
    invocationId = match[1];
  }
  return invocationId ? { InvocationId: invocationId } : {};
}

export async function memory(events, env) {
  const results = await Promise.allSettled(
    events
      .filter((event) => event.outcome === 'exceededMemory')
      .map((event) =>
        post('exceededMemory', env.ORCA_WEBHOOK_URL, {
          Outcome: event.outcome,
          ScriptName: event.scriptName,
          EventTimestampMs: event.eventTimestamp,
          ...stationInvocation(event),
        })
      )
  );
  if (results.some((result) => result.status === 'rejected'))
    throw new Error('Memory notification failed');
}

function windows(start, middle, end) {
  const iso = (time) => new Date(time).toISOString();
  const group = (from, to) =>
    `workersInvocationsAdaptive(limit:10000,filter:{datetime_geq:"${iso(from)}",datetime_lt:"${iso(to)}"}){dimensions{scriptName} sum{errors requests}}`;
  return `query($account:String!){viewer{accounts(filter:{accountTag:$account}){previous:${group(start, middle)} current:${group(middle, end)}}}}`;
}

export function increases(previous, current, end, env, test = false) {
  const minimum = Number(env.MIN_ERRORS);
  const multiplier = Number(env.ERROR_MULTIPLIER);
  if (!(minimum > 0 && multiplier > 0)) throw new Error('Invalid thresholds');
  if (previous.length >= 10000 || current.length >= 10000)
    throw new Error('Incomplete analytics');
  const valid = (row) =>
    Number.isSafeInteger(row?.errors) &&
    row.errors >= 0 &&
    Number.isSafeInteger(row.requests) &&
    row.requests >= 0;
  const before = new Map(
    previous.map((row) => [row.dimensions.scriptName, row.sum])
  );
  return current.flatMap(({ dimensions: { scriptName: worker }, sum }) => {
    const last = before.get(worker);
    if (
      !valid(last) ||
      !valid(sum) ||
      sum.errors < minimum ||
      sum.errors < last.errors * multiplier
    )
      return [];
    return [
      {
        kind: 'worker_error_increase',
        worker,
        windowEnd: new Date(end).toISOString(),
        errors: sum.errors,
        previousErrors: last.errors,
        requests: sum.requests,
        test,
      },
    ];
  });
}

export class AlertLedger {
  constructor(ctx, env) {
    this.storage = ctx.storage.sql;
    this.env = env;
    this.storage.exec(
      'CREATE TABLE IF NOT EXISTS sent (worker TEXT, windowEnd TEXT, PRIMARY KEY(worker,windowEnd))'
    );
  }
  async fetch(request) {
    const alert = await request.json();
    this.storage.exec(
      'DELETE FROM sent WHERE windowEnd < ?',
      new Date(Date.now() - 7 * 86400000).toISOString()
    );
    const claim = this.storage.exec(
      'INSERT OR IGNORE INTO sent VALUES (?,?)',
      alert.worker,
      alert.windowEnd
    );
    if (claim.rowsWritten)
      await post(
        'worker_error_increase',
        this.env.ORCA_ERROR_WEBHOOK_URL,
        alert
      );
    return new Response(null, { status: 204 });
  }
}

export async function deliver(alerts, env) {
  const ledger = env.LEDGER.get(env.LEDGER.idFromName('worker-windows'));
  let failed = false;
  for (const alert of alerts) {
    try {
      const response = await ledger.fetch('https://ledger.internal/', {
        method: 'POST',
        body: JSON.stringify(alert),
      });
      if (!response.ok) failed = true;
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error('Error notification failed');
}

export default {
  tail(events, env, ctx) {
    ctx.waitUntil(memory(events, env));
  },
  async scheduled(controller, env) {
    const end = Math.floor(controller.scheduledTime / interval) * interval;
    const response = await fetch(
      'https://api.cloudflare.com/client/v4/graphql',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          query: windows(end - 2 * interval, end - interval, end),
          variables: { account: env.ACCOUNT_ID },
        }),
      }
    );
    if (!response.ok) throw new Error(`Analytics HTTP ${response.status}`);
    const { data, errors } = await response.json();
    const account = data?.viewer?.accounts?.[0];
    if (errors?.length || !account) throw new Error('Analytics unavailable');
    await deliver(increases(account.previous, account.current, end, env), env);
  },
};
