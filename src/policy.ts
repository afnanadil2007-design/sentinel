import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Store } from './store.js';
import { Fault, id, type Principal, type Proposal } from './types.js';
import { contextDigest } from './context.js';
import { validateEvidence } from './evidence.js';
import { canonical, validateAction } from './schema.js';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const equal = (a: string, b: string) => {
    const left = Buffer.from(a), right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
};
export function requireOperator(principal: Principal): void {
    if (principal.role !== 'operator')
        throw new Fault(403, 'Read-only sessions cannot approve or execute actions.');
}
export class Policy {
    readonly ceiling = 2;
    private readonly secret: string;
    constructor(private store: Store, private clock = Date.now) {
        this.secret = store.transaction(() => {
            const secret = store.control('signing-key') ?? randomBytes(32).toString('hex');
            store.setControl('signing-key', secret);
            return secret;
        });
    }
    binding(proposal: Proposal): string { return contextDigest(proposal); }
    approve(proposalId: string, principal: Principal, ttlMs = 300000, reviewedDigest?: string): {
        token: string;
        expires: number;
    } {
        requireOperator(principal);
        if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 300000)
            throw new Fault(400, 'Approval lifetime must be at most five minutes.');
        return this.store.transaction(() => {
            this.checkKillSwitch();
            const proposal = this.store.proposal(proposalId);
            if (!proposal || proposal.state !== 'pending')
                throw new Fault(409, 'This response is no longer awaiting approval.');
            this.checkTarget(proposal);
            if (reviewedDigest !== undefined && reviewedDigest !== proposal.contextDigest)
                throw new Fault(409, 'Reviewed context changed. Reopen the response before approval.');
            const approvalId = id('apr'), expires = this.clock() + ttlMs;
            const binding = this.binding(proposal);
            const payload = `${approvalId}.${expires}.${randomBytes(16).toString('hex')}`;
            const signature = createHmac('sha256', this.secret).update(`${payload}.${binding}`).digest('hex');
            const token = `${payload}.${signature}`;
            this.store.db.prepare('INSERT INTO approvals(id,proposal_id,binding,token_hash,expires,actor) VALUES(?,?,?,?,?,?)').run(approvalId, proposal.id, binding, hash(token), expires, principal.id);
            proposal.state = 'approved';
            this.store.putProposal(proposal);
            this.store.audit(principal.id, 'approval.granted', proposal.incidentId, `Approved ${proposal.action}; exact action, arguments and reviewed evidence context bound; expires in ${ttlMs / 1000}s.`, this.clock());
            return { token, expires };
        });
    }
    execute(proposalId: string, action: unknown, rawArgs: unknown, token: unknown, principal: Principal): Proposal {
        requireOperator(principal);
        try {
            const checked = validateAction(action, rawArgs);
            if (typeof token !== 'string' || token.length > 1000)
                throw new Fault(403, 'An approval token is required.');
            return this.store.transaction(() => {
                this.checkKillSwitch();
                const proposal = this.store.proposal(proposalId);
                if (!proposal || proposal.state !== 'approved')
                    throw new Fault(409, 'This response is not approved or has already executed.');
                this.checkTarget(proposal);
                if (canonical({ action: checked.action, args: checked.args }) !== canonical({ action: proposal.action, args: proposal.args }))
                    throw new Fault(403, 'Action or arguments differ from the approved response.');
                const parts = token.split('.');
                if (parts.length !== 4)
                    throw new Fault(403, 'Invalid approval token.');
                const payload = parts.slice(0, 3).join('.');
                const expected = createHmac('sha256', this.secret).update(`${payload}.${this.binding(proposal)}`).digest('hex');
                if (!equal(expected, parts[3] ?? ''))
                    throw new Fault(403, 'Invalid approval signature.');
                const claimed = this.store.db.prepare(`UPDATE approvals SET used_at=? WHERE proposal_id=? AND token_hash=? AND binding=? AND actor=? AND used_at IS NULL AND expires>? RETURNING id`).get(this.clock(), proposalId, hash(token), this.binding(proposal), principal.id, this.clock());
                if (!claimed)
                    throw new Fault(403, 'Approval expired, belongs to another session, or was already used.');
                if (checked.action === 'incident.acknowledge' && 'incidentId' in checked.args) {
                    const incident = this.store.incident(checked.args.incidentId)!;
                    incident.state = 'acknowledged';
                    incident.note = checked.args.note;
                    incident.updatedAt = this.clock();
                    this.store.putIncident(incident);
                }
                else if ('monitorId' in checked.args) {
                    const monitor = this.store.monitor(checked.args.monitorId)!;
                    monitor.pausedUntil = this.clock() + checked.args.minutes * 60000;
                    this.store.putMonitor(monitor);
                }
                proposal.state = 'executed';
                this.store.putProposal(proposal);
                this.store.audit(principal.id, 'action.executed', proposal.incidentId, `${proposal.action} ${canonical(proposal.args)}`, this.clock());
                return proposal;
            });
        }
        catch (error) {
            this.store.audit(principal.id, 'execution.denied', this.store.proposal(proposalId)?.incidentId ?? proposalId, error instanceof Fault ? error.message : 'Execution failed; transaction rolled back.', this.clock());
            throw error;
        }
    }
    reject(proposalId: string, principal: Principal): void {
        requireOperator(principal);
        this.store.transaction(() => {
            const proposal = this.store.proposal(proposalId);
            if (!proposal || !['pending', 'approved'].includes(proposal.state))
                throw new Fault(409, 'Response cannot be rejected in its current state.');
            proposal.state = 'rejected';
            this.store.putProposal(proposal);
            this.store.audit(principal.id, 'approval.rejected', proposal.incidentId, 'Human rejected the proposed response.', this.clock());
        });
    }
    setKillSwitch(enabled: boolean, principal: Principal): void {
        requireOperator(principal);
        this.store.transaction(() => {
            this.store.setControl('kill-switch', String(enabled));
            this.store.audit(principal.id, 'control.changed', 'system', enabled ? 'Execution stopped. Monitoring continues.' : 'Execution restored; approvals remain required.', this.clock());
        });
    }
    private checkKillSwitch(): void { if (this.store.control('kill-switch') === 'true')
        throw new Fault(423, 'Execution is stopped. Monitoring continues; release the kill switch before approval.'); }
    private checkTarget(proposal: Proposal): void {
        const checked = validateAction(proposal.action, proposal.args);
        const incident = this.store.incident(proposal.incidentId);
        if (!incident || !['open', 'acknowledged'].includes(incident.state))
            throw new Fault(409, 'Incident has resolved or ended; this proposal is stale.');
        if (this.clock() - proposal.createdAt > 30 * 60000)
            throw new Fault(409, 'Response is stale. Assemble a fresh response from current evidence.');
        if (!proposal.contextDigest || proposal.contextDigest !== this.binding(proposal))
            throw new Fault(409, 'Frozen reviewed evidence context was changed. Assemble a fresh response.');
        validateEvidence(this.store, proposal, incident, this.clock());
        if ('incidentId' in checked.args && (checked.args.incidentId !== incident.id || incident.state !== 'open'))
            throw new Fault(409, 'Incident is no longer open for acknowledgement.');
        if ('monitorId' in checked.args && (checked.args.monitorId !== incident.monitorId || !this.store.monitor(checked.args.monitorId)))
            throw new Fault(403, 'Monitor does not belong to this incident.');
    }
}
