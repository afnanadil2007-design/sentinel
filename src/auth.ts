import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { Store } from './store.js';
import { RateLimiter } from './limits.js';
import { Fault, type Principal } from './types.js';

/** scrypt, N=2^16 r=8 p=1: about 64 MiB per hash. Parameters are stored in each hash so they can be raised later. */
export const SCRYPT: Readonly<{ N: number; r: number; p: number; keylen: number }> = Object.freeze({ N: 65536, r: 8, p: 1, keylen: 32 });
const MAX_N = 2 ** 20;
export const SESSION_ABSOLUTE_MS = 12 * 3600_000;
export const SESSION_IDLE_MS = 2 * 3600_000;
const USERNAME = /^[a-z][a-z0-9_.-]{2,31}$/;
const run = (password: string, salt: Buffer, N: number, r: number, p: number, keylen: number) => new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, keylen, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key)));
export function checkPasswordPolicy(password: string): void {
    if (Buffer.byteLength(password) < 12 || Buffer.byteLength(password) > 256)
        throw new Fault(400, 'Passwords must be 12 to 256 bytes long.');
    if (new Set(password).size < 5)
        throw new Fault(400, 'Choose a password with more variety.');
}
export async function hashPassword(password: string, params = SCRYPT): Promise<string> {
    const salt = randomBytes(16);
    const key = await run(password, salt, params.N, params.r, params.p, params.keylen);
    return ['scrypt', params.N, params.r, params.p, salt.toString('base64'), key.toString('base64')].join('$');
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
    const [scheme, N, r, p, salt, key] = stored.split('$');
    if (scheme !== 'scrypt' || !N || !r || !p || !salt || !key)
        return false;
    const params = { N: Number(N), r: Number(r), p: Number(p) };
    if (![params.N, params.r, params.p].every(Number.isInteger) || params.N < 2 || params.N > MAX_N || params.r < 1 || params.r > 16 || params.p < 1 || params.p > 4)
        return false;
    const expected = Buffer.from(key, 'base64');
    const actual = await run(password, Buffer.from(salt, 'base64'), params.N, params.r, params.p, expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
let dummy: Promise<string> | undefined;
/** Unknown usernames still pay one full hash comparison, so response time does not reveal which names exist. */
const dummyHash = () => dummy ??= hashPassword('sentinel-not-a-real-password');
export interface Session { token: string; principal: Principal; expiresAt: number }
export class Auth {
    private byIp = new RateLimiter(500);
    private failures = new Map<string, { count: number; until: number }>();
    private inflight = 0;
    constructor(private store: Store, private clock: () => number = Date.now) { }
    hasOperator(): boolean {
        return !!this.store.db.prepare("SELECT 1 FROM users WHERE role='operator' AND disabled=0 LIMIT 1").get();
    }
    users(): { username: string; role: string; disabled: boolean; createdAt: number }[] {
        return (this.store.db.prepare('SELECT username, role, disabled, created_at FROM users ORDER BY username').all() as { username: string; role: string; disabled: number; created_at: number }[])
            .map(row => ({ username: row.username, role: row.role, disabled: !!row.disabled, createdAt: Number(row.created_at) }));
    }
    async createUser(username: string, role: 'operator' | 'viewer', password: string): Promise<void> {
        if (!USERNAME.test(username))
            throw new Fault(400, 'Usernames are 3 to 32 characters: lowercase letters, digits, dot, dash or underscore, starting with a letter.');
        if (role !== 'operator' && role !== 'viewer')
            throw new Fault(400, 'Role must be operator or viewer.');
        checkPasswordPolicy(password);
        const hash = await hashPassword(password);
        this.store.transaction(() => {
            if (this.store.db.prepare('SELECT 1 FROM users WHERE username=?').get(username))
                throw new Fault(409, 'That user already exists. Use the password command to change it.');
            this.store.db.prepare('INSERT INTO users(username,role,password_hash,created_at) VALUES(?,?,?,?)').run(username, role, hash, this.clock());
            this.store.audit('auth-cli', 'user.created', username, `Created ${role} user.`, this.clock());
        });
    }
    async setPassword(username: string, password: string): Promise<void> {
        checkPasswordPolicy(password);
        const hash = await hashPassword(password);
        this.store.transaction(() => {
            const changed = Number(this.store.db.prepare('UPDATE users SET password_hash=? WHERE username=?').run(hash, username).changes);
            if (!changed)
                throw new Fault(404, 'No such user.');
            this.store.db.prepare('DELETE FROM sessions WHERE username=?').run(username);
            this.store.audit('auth-cli', 'user.password.changed', username, 'Password replaced and every session for this user revoked.', this.clock());
        });
    }
    disableUser(username: string): void {
        this.store.transaction(() => {
            if (!Number(this.store.db.prepare('UPDATE users SET disabled=1 WHERE username=?').run(username).changes))
                throw new Fault(404, 'No such user.');
            this.store.db.prepare('DELETE FROM sessions WHERE username=?').run(username);
            this.store.audit('auth-cli', 'user.disabled', username, 'User disabled and sessions revoked.', this.clock());
        });
    }
    revokeSessions(username: string): number {
        return this.store.transaction(() => {
            const removed = Number(this.store.db.prepare('DELETE FROM sessions WHERE username=?').run(username).changes);
            this.store.audit('auth-cli', 'session.revoked', username, `Revoked ${removed} session(s).`, this.clock());
            return removed;
        });
    }
    /** Generic failure text for every cause. Rate limits apply per source address and per submitted username. */
    async login(username: unknown, password: unknown, source: string, previousToken?: string): Promise<Session> {
        const now = this.clock();
        if (!this.byIp.hit(`ip:${source}`, 20, 60_000, now))
            throw new Fault(429, 'Too many sign-in attempts. Wait a minute and try again.');
        const name = typeof username === 'string' ? username.trim().toLowerCase() : '';
        const key = `user:${name.slice(0, 64)}`;
        const failure = this.failures.get(key);
        if (failure && failure.count >= 5 && failure.until > now)
            throw new Fault(429, 'Too many failed sign-ins for this account. Wait a few minutes and try again.');
        if (this.inflight >= 2)
            throw new Fault(429, 'The server is busy verifying other sign-ins. Try again in a moment.');
        const row = typeof password === 'string' && password.length <= 256 && USERNAME.test(name)
            ? this.store.db.prepare('SELECT username, role, password_hash, disabled FROM users WHERE username=?').get(name) as { username: string; role: 'operator' | 'viewer'; password_hash: string; disabled: number } | undefined
            : undefined;
        this.inflight++;
        let ok: boolean;
        try {
            ok = await verifyPassword(typeof password === 'string' ? password.slice(0, 256) : '', row?.password_hash ?? await dummyHash());
        }
        finally {
            this.inflight--;
        }
        if (!row || !ok || row.disabled) {
            const entry = failure && failure.until > now ? failure : { count: 0, until: now + 5 * 60_000 };
            entry.count++;
            entry.until = now + 5 * 60_000;
            this.failures.set(key, entry);
            if (this.failures.size > 1000)
                for (const [k, v] of this.failures)
                    if (v.until <= now)
                        this.failures.delete(k);
            this.store.audit('request', 'login.failed', row ? row.username : 'system', 'Sign-in refused.', now);
            throw new Fault(401, 'Invalid username or password.');
        }
        this.failures.delete(key);
        const token = randomBytes(32).toString('hex');
        this.store.transaction(() => {
            // A new random identifier on every login; the presented one is destroyed so a fixed cookie cannot survive.
            if (previousToken)
                this.store.db.prepare('DELETE FROM sessions WHERE token_digest=?').run(digest(previousToken));
            this.store.db.prepare('INSERT INTO sessions(token_digest,username,created_at,expires_at,last_seen) VALUES(?,?,?,?,?)').run(digest(token), row.username, now, now + SESSION_ABSOLUTE_MS, now);
            this.store.db.prepare(`DELETE FROM sessions WHERE username=? AND token_digest NOT IN
                (SELECT token_digest FROM sessions WHERE username=? ORDER BY created_at DESC LIMIT 5)`).run(row.username, row.username);
            this.store.audit(`user:${row.username}`, 'login.succeeded', row.username, `Signed in as ${row.role}.`, now);
        });
        return { token, principal: { id: `user:${row.username}`, role: row.role }, expiresAt: now + SESSION_ABSOLUTE_MS };
    }
    session(token: string | undefined): Principal | null {
        if (!token)
            return null;
        const now = this.clock();
        const row = this.store.db.prepare(`SELECT s.token_digest, s.expires_at, s.last_seen, u.username, u.role, u.disabled FROM sessions s
            JOIN users u ON u.username=s.username WHERE s.token_digest=?`).get(digest(token)) as { token_digest: string; expires_at: number; last_seen: number; username: string; role: 'operator' | 'viewer'; disabled: number } | undefined;
        if (!row || row.disabled || Number(row.expires_at) <= now || now - Number(row.last_seen) > SESSION_IDLE_MS) {
            if (row)
                this.store.db.prepare('DELETE FROM sessions WHERE token_digest=?').run(row.token_digest);
            return null;
        }
        if (now - Number(row.last_seen) > 60_000)
            this.store.db.prepare('UPDATE sessions SET last_seen=? WHERE token_digest=?').run(now, row.token_digest);
        return { id: `user:${row.username}`, role: row.role };
    }
    logout(token: string | undefined): void {
        if (!token)
            return;
        const row = this.store.db.prepare('SELECT username FROM sessions WHERE token_digest=?').get(digest(token)) as { username: string } | undefined;
        if (!row)
            return;
        this.store.db.prepare('DELETE FROM sessions WHERE token_digest=?').run(digest(token));
        this.store.audit(`user:${row.username}`, 'session.ended', row.username, 'Signed out.', this.clock());
    }
}
