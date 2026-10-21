import { createHash } from 'node:crypto';
import { canonical } from './schema.js';
import type { Proposal } from './types.js';
/** Mutable workflow state and the digest itself are excluded; every reviewed field is included. */
export function contextDigest(proposal: Proposal): string {
    const { id, incidentId, action, args, rationale, uncertainty, evidenceIds, snapshot, createdAt, engine } = proposal;
    return createHash('sha256').update(canonical({
        id, incidentId, action, args, rationale, uncertainty, evidenceIds, snapshot, createdAt, engine,
    })).digest('hex');
}
