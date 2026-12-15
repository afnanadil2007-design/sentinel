import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const main = join(root, 'build/src/main.js');
export const PASSWORD = 'correct horse battery staple';
export const freePort = () => new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
    s.on('error', reject);
});
export interface Running { child: ChildProcess; output: () => string; exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }> }
/** Starts the real server with a scrubbed environment, like a systemd unit: nothing from the developer's shell leaks in. */
export function launch(env: Record<string, string>): Running {
    const child = spawn(process.execPath, [main], { cwd: root, env: { PATH: process.env.PATH ?? '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout!.on('data', d => { text += d; });
    child.stderr!.on('data', d => { text += d; });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));
    return { child, output: () => text, exited };
}
export async function until(fn: () => boolean | Promise<boolean>, label: string, ms = 8000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 50)); }
    throw new Error(`Timed out waiting for ${label}`);
}
export const cloudEnv = (dir: string, port: number, extra: Record<string, string> = {}) => ({
    SENTINEL_MODE: 'cloud', SENTINEL_DB: join(dir, 'sentinel.db'), SENTINEL_PORT: String(port), SENTINEL_HOST: '127.0.0.1', SENTINEL_CONFIG: join(dir, 'monitors.json'), ...extra,
});
