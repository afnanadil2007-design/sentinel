# Evidence ownership and approval policy

A target activation has an opaque `Monitor.revision`. A change of target/kind or
re-enabling a removed monitor creates a new revision and resets confirmation.
`monitor_revisions` retains original definition snapshots. Each incident ID is an
explicit episode with a monitor snapshot and its two triggering observation IDs.
Both opening failures and later observations carry that revision, target and
episode ID. Healthy checks that close an episode remain in that episode.

Probes carry the revision captured before network I/O. Results from superseded or
disabled revisions, and out-of-order results, remain unassigned historical records
and cannot update current state. The first failure is unassigned until the second
consecutive failure atomically opens an episode and links both triggers.

## Freshness

A stale proposal can be assembled for inspection. Approval and execution both
require verified ownership, the current enabled target revision, and a latest
**failing** observation in both the frozen snapshot and current episode evidence.
Unknown or healthy evidence cannot authorize the action. Age must be nonnegative
and within the following inclusive boundary:

| Action | Maximum age |
| --- | --- |
| Acknowledgement | `min(30 minutes, max(10 minutes, 3 × current interval))` |
| Internal manual pause | `min(5 minutes, max(1 minute, 2 × current interval))` |

The grace window tolerates check jitter; the caps prevent day-old operations with
long check intervals. Pausing observation has a tighter limit because it reduces
visibility. At a one-minute interval, acknowledgement permits ten minutes; pause
permits two minutes. Future-dated observations are refused. There is no stale
acknowledgement override. Proposal age is separately capped at thirty minutes;
approval lifetime is at most five minutes and can end sooner when evidence ages.

The backend clock is authoritative. The UI advances age/readiness every fifteen
seconds without fetching new checks or moving focus. It disables stale/unknown
Review and offers refresh plus replacement when current evidence permits it.
Samples are static and age normally. Use a **new** database path for another fresh
demonstration, never remove or reset an existing one.

## Frozen context

A proposal freezes up to forty latest observations plus both opening triggers,
the monitor snapshot, episode/revision IDs and trigger IDs. Its SHA-256 digest
includes proposal/incident IDs, exact action/arguments, rationale, uncertainty,
ordered evidence IDs, full snapshot, creation time and deterministic engine label.
Mutable workflow state and the digest field itself are excluded.

Approval verifies the digest, stored observation contents and episode/revision
ownership, then checks freshness. The browser submits the digest it displayed.
The HMAC covers the approval nonce, expiry and context digest. Execution repeats
context, ownership, freshness, role, kill-switch and argument checks before the
actor-bound atomic one-use claim. Claim, local database effect and audit commit in
one transaction. Changes to reviewed rationale, evidence IDs, snapshot or source
observations invalidate execution. New checks do not mutate the frozen snapshot:
unknown/healthy latest evidence blocks execution, and the old snapshot still ages
when newer checks are fresh. Replace a response to review new evidence.

This binds reviewed local context, not the truth of a remote symptom or a root
cause. An administrator able to rewrite code, keys and database records is outside
the trust boundary. No external-effect exactly-once guarantee is claimed.

## Lifecycle and migration

Two healthy checks resolve an episode. Removal marks it `removed`; a target change
marks it `superseded`. Configuration transitions never imply recovery. Each
transition invalidates pending/approved responses in the same transaction, with a
visible reason. Executed/rejected history remains intact. Historical detail uses
the original monitor snapshot and has no enabled Review action.

Version 1 recorded no target revisions or episode links. The version 2 migration
preserves observations as `legacy-ambiguous` with null target/revision/episode.
It preserves old content, audit and signing material; marks active legacy incidents
superseded; invalidates their unexecuted proposals; and resets confirmation for new
verified checks. The current definition receives a revision **at cutover**, not a
fictional historical revision. Legacy detail labels monitor-wide unassigned records
and excludes them from incident evidence/proposals. Migration is transactional and
idempotent. Only a generated v1 fixture was migrated for this release; existing
ignored local databases were not opened or reset.

To retain v1's SQL CHECK and unique-index compatibility, the SQL incident `state`
column stores `resolved` for every terminal JSON state. Typed JSON/API states and
all lifecycle/policy/UI logic distinguish `resolved`, `removed` and `superseded`.
The compatibility column is not treated as a recovery observation.

The agent suggests acknowledgement only for open incidents. Acknowledged incidents
receive no automatic pause. The dispatcher retains an internal, explicitly
requested 5/15-minute schedule pause, protected by stricter freshness, exact
arguments, human approval and automatic resumption. There is no HTTP/UI endpoint
for creating manual-pause proposals; the primitive does not imply a suggested
investigation step.
