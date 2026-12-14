# Worker alerts

`trainlcd-worker-alerts` receives Tail events from the TrainLCD account. The consumer has no public route. Only invocations with outcome `exceededMemory` trigger a JSON POST to the `ORCA_WEBHOOK_URL` secret. Each POST contains the producer's `Outcome`, `ScriptName`, and `EventTimestampMs`. A failed delivery is recorded as a Worker error. Memory notifications have no durable retry queue.

The Cron trigger runs four minutes after each quarter hour. It reads the two latest completed UTC quarter hours from Cloudflare's account-level `workersInvocationsAdaptive` GraphQL dataset. It compares `sum.errors` and includes `sum.requests` for the current window. Only Workers with numeric observations in both windows qualify. A missing group or failed query cannot establish a zero. Adaptive sampling and reporting delays may affect totals. Historical windows are not backfilled.

Set `MIN_ERRORS` and `ERROR_MULTIPLIER` in this Worker's Wrangler configuration to tune sensitivity. The defaults are 5 and 2. An observed increase from zero still requires five errors. Alerts go to the separate `ORCA_ERROR_WEBHOOK_URL` secret. The SQLite-backed Durable Object claims the Worker and window before posting and retains claims for seven days. This prevents concurrent or repeated runs from posting twice. Failed or ambiguous deliveries retain their claim, so an operator should reconcile them against the receiver. Error notifications from regular Cron invocations have `test: false`.

## Deployment and ownership

Deploy the consumer first with `npx wrangler deploy --config alerts/wrangler.jsonc`. Register both webhook secrets on the consumer, plus `CF_ANALYTICS_TOKEN` with Account Analytics Read scoped to the monitored account. Use the dashboard or interactive Wrangler secret input. Deployment and changes to producer settings require Workers Scripts Write on the account. Tail Workers require Workers Paid or Enterprise. Do not register the webhook secrets on producers.

| Source repository | Deployed producers |
| --- | --- |
| Functions | trainlcd-worker-dev, trainlcd-worker |
| StationAPI | stationapi-stg, stationapi |
| THQ | thq-staging |
| DecisionRAG | trainlcd-decision-rag |
| Theia | trainlcd-theia |
| Website | trainlcd-lp, trainlcd-www, trainlcd-status |

The Functions configuration declares both environments. Each producer repository owns its Tail attachment in its deployment configuration. A live script-settings change alone does not update that repository. Compare the account's Workers Scripts list against this inventory when adding or removing producers. The consumer itself has no recursive Tail attachment.

For a local check with mock webhook responses, run `node alerts/worker.test.mjs` and `node alerts/workerd.test.mjs`. Validate packaging with `npx wrangler deploy --dry-run --config alerts/wrangler.jsonc`.

StationAPI alerts may also include `InvocationId`, the UUID v4 from that invocation's `stationapi.start` console record. Search producer logs for the UUID to see its start and any GraphQL operation label recorded before termination. The consumer reads only the failing event's logs and sends the original three fields if the marker is missing, malformed or ambiguous. Other producers keep the three-field payload. The existing Orca automation matches `body.Outcome`. Its event summary picks only the three legacy fields. To inspect the ID, open the run's saved webhook call file and read `payload.body.value.InvocationId`. Existing production call files retain the JSON body under this path's parent. Retention of the new field during a real production OOM still requires confirmation.
