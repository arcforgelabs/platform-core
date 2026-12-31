# Attended support sessions

Run the example from the Console directory with the locked dependencies installed.

```sh
pnpm exec vitest run --project worker worker/gateways/attended.test.ts
```

The example runs a gateway against SQLite and a simulated terminal. It never connects to a customer machine.

## Service boundary

Create `persistentAttendedGateway` inside the authenticated backend. Bind it to the uncached system pool, the account and the authenticated staff subject. The operator supplies a job ID. Never accept a grant, target, privilege, clock or supervisor from request JSON.

1. The approval adapter verifies a fresh hardware decision, device policy, operator eligibility, selected account and target, requested level, reason and required notices. Return the approved record or refuse. An identity token alone cannot approve a job.
2. The gateway uses the lifecycle transaction and computer reservation. A job ID is single-use in its account. The ledger stores the selected grant fields and timestamps. Keep secrets out of the reason.
3. The private transport calls `customerSessionManager` on the enrolled host. Keep host authentication and the terminal channel outside the journal. Return a connection handle only to the authenticated operator. Never serialize the handle into a browser response.
4. On manual close or disconnect, call `close(job)`. After an interrupted request or on a deadline alarm, call `reconcile(job)` for the original operator and account. Reconciliation never starts a session. A missing or partial shutdown report leaves the reservation in place.

## Supervisor requirements

Use a machine-local exclusive section for admission and shutdown. Track the actual computer, instance and current boot independently of gateway input. Use a trusted clock. Bound every transport operation so an unresponsive connection cannot hold the machine lock indefinitely.

- `claim` must check the live job reservation, approval and local lease and consume it exactly once. A sealed job stays sealed across restarts. Reject stale or mismatched jobs.
- `attach` returns an opaque terminal handle after connection, without waiting for the user to finish. The host supervisor must enforce the absolute deadline even if the gateway disappears. The deadline is the earlier of grant expiry and two hours from the original grant start.
- `seal` prevents new connections for that job, even if a delayed start arrives after closure. `terminate` ends only that job's supervised workload. Both must be idempotent. Shutdown may run on both sides of a failed handoff.
- `observe` reports the grant and connection independently from current host state, with a fresh timestamp. Never synthesize success from an expired deadline or a successful stop request.

Import the implementation alongside the grant, storage and database modules. No schema migration is needed. Keep installation configuration, host pins, identity assignments and live verification evidence in the deployment system.
