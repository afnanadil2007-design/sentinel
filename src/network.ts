import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import tls from 'node:tls';
import { id, type Monitor, type Observation } from './types.js';
export function isPrivateAddress(ip: string): boolean {
    if (isIP(ip) === 4) {
        const [a = 0, b = 0, c = 0] = ip.split('.').map(Number);
        return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && (b === 168 || b === 0 && (c === 0 || c === 2) || b === 88 && c === 99) || a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113 || a >= 224;
    }
    if (isIP(ip) !== 6)
        return true;
    let value = ip.toLowerCase();
    const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(value);
    if (dotted) {
        const [a = 0, b = 0, c = 0, d = 0] = dotted.slice(1).map(Number);
        value = `${value.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    }
    const halves = value.split('::');
    const head = (halves[0] ?? '').split(':').filter(Boolean), tail = (halves[1] ?? '').split(':').filter(Boolean);
    const groups = (halves.length === 2 ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head).map(g => parseInt(g, 16));
    const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
    const embedded = () => `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`;
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && (g4 === 0 && g5 === 0xffff || g4 === 0xffff && g5 === 0))
        return isPrivateAddress(embedded());
    if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 || g0 === 0x2002)
        return true;
    return (g0 & 0xe000) !== 0x2000 || g0 === 0x2001 && (g1 < 0x200 || g1 === 0xdb8) || g0 === 0x3fff && g1 < 0x1000;
}
export function targetUrl(raw: string, kind: 'http' | 'tls'): URL {
    const url = new URL(kind === 'tls' && !raw.includes('://') ? `https://${raw}` : raw);
    if (!['http:', 'https:'].includes(url.protocol) || kind === 'tls' && url.protocol !== 'https:' || url.username || url.password || url.hash)
        throw new Error('Only credential-free HTTP(S) targets are supported; TLS requires HTTPS.');
    return url;
}
export async function publicAddresses(host: string, resolver = lookup): Promise<string[]> {
    host = host.replace(/^\[|\]$/g, '');
    if (/^(localhost|.*\.(localhost|local|internal|home\.arpa))$/i.test(host))
        throw new Error('Private hostname refused.');
    let addresses: string[];
    if (isIP(host))
        addresses = [host];
    else {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            addresses = await Promise.race([
                resolver(host, { all: true, verbatim: true }).then(rows => rows.map(row => row.address)),
                new Promise<string[]>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('DNS lookup timed out.')), 2000); }),
            ]);
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    if (!addresses.length || addresses.some(isPrivateAddress))
        throw new Error('Private, reserved or mixed DNS addresses refused.');
    return addresses;
}
export function requestOnce(url: URL, addresses: string[], timeoutMs: number): Promise<{
    status: number;
    latencyMs: number;
}> {
    return new Promise((resolve, reject) => {
        const started = performance.now();
        const transport = url.protocol === 'https:' ? httpsRequest : httpRequest;
        const req = transport(url, { method: 'GET', agent: false, headers: { 'user-agent': 'Sentinel/0.1 monitoring', accept: '*/*' }, lookup: (_host, _options, cb) => cb(null, addresses.map(address => ({ address, family: isIP(address) as 4 | 6 }))) }, response => {
            resolve({ status: response.statusCode ?? 0, latencyMs: Math.round(performance.now() - started) });
            response.destroy();
        });
        const timer = setTimeout(() => req.destroy(new Error('Check timed out.')), timeoutMs);
        req.on('close', () => clearTimeout(timer));
        req.on('error', reject);
        req.end();
    });
}
export async function inspectTls(url: URL, addresses: string[], timeoutMs: number, ca?: Buffer): Promise<{
    days: number;
    trusted: boolean;
    latencyMs: number;
}> {
    return new Promise((resolve, reject) => {
        const started = performance.now();
        const host = url.hostname.replace(/^\[|\]$/g, '');
        const socket = tls.connect({ ...(ca ? { ca } : {}), host, port: Number(url.port || 443), servername: isIP(host) ? '' : host, rejectUnauthorized: false, lookup: (_host, _options, cb) => cb(null, addresses.map(address => ({ address, family: isIP(address) as 4 | 6 }))) }, () => {
            const cert = socket.getPeerCertificate();
            if (!cert.valid_to) {
                socket.destroy();
                reject(new Error('No certificate presented.'));
                return;
            }
            const days = Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86400000);
            // IP targets also need identity validation; authorization alone is insufficient without SNI.
            const trusted = socket.authorized && tls.checkServerIdentity(host, cert) === undefined;
            resolve({ days, trusted, latencyMs: Math.round(performance.now() - started) });
            socket.destroy();
        });
        const timer = setTimeout(() => socket.destroy(new Error('TLS check timed out.')), timeoutMs);
        socket.on('close', () => clearTimeout(timer));
        socket.on('error', reject);
    });
}
/** When every resolved address fails, Node throws an AggregateError whose own message is empty. */
export function failureMessage(error: unknown): string {
    if (error instanceof AggregateError) {
        const codes = [...new Set(error.errors.map(e => (e as { code?: unknown }).code).filter((code): code is string => typeof code === 'string'))];
        return codes.length ? `Connection failed (${codes.join(', ')}).` : 'Connection failed.';
    }
    return error instanceof Error && error.message ? error.message : 'Check unavailable.';
}
export async function checkMonitor(monitor: Monitor, now = Date.now()): Promise<Observation> {
    const base: Observation = { id: id('obs'), monitorId: monitor.id, revision: monitor.revision, target: monitor.target, at: now, outcome: 'unknown', message: '', latencyMs: null, statusCode: null, daysRemaining: null, source: monitor.target, mode: monitor.mode };
    let destinationValidated = false;
    try {
        if (monitor.kind === 'heartbeat')
            throw new Error('Heartbeat check requires a recorded ping.');
        const url = targetUrl(monitor.target, monitor.kind);
        const addresses = await publicAddresses(url.hostname);
        destinationValidated = true;
        if (monitor.kind === 'http') {
            const result = await requestOnce(url, addresses, monitor.timeoutMs);
            return { ...base, outcome: result.status >= 200 && result.status < 300 ? 'healthy' : 'failing', message: result.status >= 300 && result.status < 400 ? `HTTP ${result.status}; redirect refused by policy.` : `HTTP ${result.status} in ${result.latencyMs} ms.`, statusCode: result.status, latencyMs: result.latencyMs };
        }
        const result = await inspectTls(url, addresses, monitor.timeoutMs);
        return { ...base, outcome: result.trusted && result.days > monitor.warnDays ? 'healthy' : 'failing', message: result.trusted ? `Certificate expires in ${result.days} days; warning threshold ${monitor.warnDays} days.` : 'Certificate trust or hostname validation failed.', daysRemaining: result.days, latencyMs: result.latencyMs };
    }
    catch (error) {
        return { ...base, outcome: destinationValidated ? 'failing' : 'unknown', message: failureMessage(error) };
    }
}
