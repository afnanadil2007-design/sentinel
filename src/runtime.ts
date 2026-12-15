import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { isIP } from 'node:net';
import { isPrivateAddress } from './network.js';
import { DEFAULT_PORTS, type EgressPolicy } from './monitors.js';

export interface RuntimeConfig {
    mode: 'local' | 'cloud';
    host: string;
    port: number;
    dbPath: string;
    configPath: string | undefined;
    /** https origin of a trusted TLS-terminating proxy in front of the dashboard, if any. */
    publicOrigin: string | null;
    egress: EgressPolicy;
    retentionDays: number;
    telegram: { token: string; chatId: string } | null;
    heartbeat: { port: number; host: string; hosts: string[] } | null;
}
type Env = Record<string, string | undefined>;
/** Secrets must come from a file readable by the service user only. */
export function readSecretFile(path: string, label: string): string {
    if (!isAbsolute(path))
        throw new Error(`${label} must be an absolute path.`);
    const info = statSync(path);
    if (!info.isFile() || (info.mode & 0o077) !== 0)
        throw new Error(`${label} must be a regular file with mode 0600 or 0400 (no group or world access).`);
    const value = readFileSync(path, 'utf8').trim();
    if (!value)
        throw new Error(`${label} is empty.`);
    return value;
}
const list = (value: string | undefined) => (value ?? '').split(',').map(part => part.trim().toLowerCase()).filter(Boolean);
export function loadRuntime(env: Env = process.env): RuntimeConfig {
    const mode = env.SENTINEL_MODE ?? 'local';
    if (mode !== 'local' && mode !== 'cloud')
        throw new Error('SENTINEL_MODE must be local or cloud.');
    if (/^(1|true)$/i.test(env.NODE_USE_ENV_PROXY ?? ''))
        throw new Error('NODE_USE_ENV_PROXY is refused: an environment proxy would bypass the egress address checks.');
    const port = Number(env.SENTINEL_PORT ?? 4317);
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
        throw new Error('Choose a port from 1024 to 65535.');
    const host = env.SENTINEL_HOST ?? '127.0.0.1';
    const loopback = host === '127.0.0.1' || host === '::1';
    if (mode === 'local' && !loopback)
        throw new Error('Local mode listens on loopback only.');
    if (!loopback && (isIP(host) === 0 || !isPrivateAddress(host) || host === '0.0.0.0' || host === '::'))
        throw new Error('SENTINEL_HOST must be loopback or a specific private interface address. Wildcard and public binds are refused.');
    let publicOrigin: string | null = null;
    if (env.SENTINEL_PUBLIC_ORIGIN) {
        if (mode !== 'cloud')
            throw new Error('SENTINEL_PUBLIC_ORIGIN applies to cloud mode only.');
        const url = new URL(env.SENTINEL_PUBLIC_ORIGIN);
        if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password)
            throw new Error('SENTINEL_PUBLIC_ORIGIN must be a bare https origin such as https://sentinel.example.');
        publicOrigin = url.origin;
    }
    const dbPath = env.SENTINEL_DB ?? 'data/sentinel.db';
    if (mode === 'cloud' && (!env.SENTINEL_DB || !isAbsolute(env.SENTINEL_DB)))
        throw new Error('Cloud mode requires SENTINEL_DB to be an absolute path on durable storage.');
    const ports = list(env.SENTINEL_ALLOWED_PORTS).map(Number);
    if (ports.some(p => !Number.isInteger(p) || p < 1 || p > 65535))
        throw new Error('SENTINEL_ALLOWED_PORTS must be a comma-separated list of ports.');
    const hosts = list(env.SENTINEL_ALLOWED_HOSTS);
    if (hosts.some(h => !/^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(h)))
        throw new Error('SENTINEL_ALLOWED_HOSTS must list host names or *.suffix patterns.');
    const retentionDays = Number(env.SENTINEL_RETENTION_DAYS ?? 30);
    if (!Number.isInteger(retentionDays) || retentionDays < 7 || retentionDays > 365)
        throw new Error('SENTINEL_RETENTION_DAYS must be 7 to 365.');
    const tokenPath = env.SENTINEL_TELEGRAM_TOKEN_FILE ?? (env.CREDENTIALS_DIRECTORY ? `${env.CREDENTIALS_DIRECTORY}/telegram-token` : undefined);
    const chatPath = env.SENTINEL_TELEGRAM_CHAT_FILE ?? (env.CREDENTIALS_DIRECTORY ? `${env.CREDENTIALS_DIRECTORY}/telegram-chat` : undefined);
    let telegram: RuntimeConfig['telegram'] = null;
    const present = (path: string | undefined) => { try { return !!path && statSync(path).isFile(); } catch { return false; } };
    if (present(tokenPath) !== present(chatPath))
        throw new Error('Telegram needs both a bot token file and a chat id file; only one was found.');
    if (present(tokenPath) && present(chatPath))
        telegram = { token: readSecretFile(tokenPath!, 'Telegram token file'), chatId: readSecretFile(chatPath!, 'Telegram chat id file') };
    let heartbeat: RuntimeConfig['heartbeat'] = null;
    if (env.SENTINEL_HEARTBEAT_PORT) {
        const hbPort = Number(env.SENTINEL_HEARTBEAT_PORT);
        if (!Number.isInteger(hbPort) || hbPort < 1024 || hbPort > 65535 || hbPort === port)
            throw new Error('SENTINEL_HEARTBEAT_PORT must be an unprivileged port different from SENTINEL_PORT.');
        const hbHost = env.SENTINEL_HEARTBEAT_HOST ?? '127.0.0.1';
        const hbLoopback = hbHost === '127.0.0.1' || hbHost === '::1';
        if (!hbLoopback && (isIP(hbHost) === 0 || !isPrivateAddress(hbHost) || hbHost === '0.0.0.0' || hbHost === '::'))
            throw new Error('SENTINEL_HEARTBEAT_HOST must be loopback or a specific private interface address. Wildcard and public binds are refused.');
        heartbeat = { port: hbPort, host: hbHost, hosts: list(env.SENTINEL_HEARTBEAT_HOSTS) };
    }
    return {
        mode, host, port, dbPath: resolve(dbPath), configPath: env.SENTINEL_CONFIG || undefined, publicOrigin,
        egress: { allowedHosts: hosts.length ? hosts : null, allowedPorts: new Set(ports.length ? ports : DEFAULT_PORTS) },
        retentionDays, telegram, heartbeat,
    };
}
