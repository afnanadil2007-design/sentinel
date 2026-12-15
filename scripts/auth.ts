import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from '../src/store.js';
import { Auth } from '../src/auth.js';

/** Reads a password without echo on a terminal, or the first line of piped stdin. Never from argv. */
export function readPassword(prompt: string): Promise<string> {
    const input = process.stdin;
    if (!input.isTTY) {
        return new Promise((done, fail) => {
            let text = '';
            input.setEncoding('utf8');
            input.on('data', chunk => { text += chunk; });
            input.on('end', () => (text.split('\n')[0] ?? '').trim() ? done((text.split('\n')[0] ?? '').replace(/\r$/, '')) : fail(new Error('No password was provided on stdin.')));
            input.on('error', fail);
        });
    }
    process.stderr.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    return new Promise((done, fail) => {
        let value = '';
        const finish = (error?: Error) => {
            input.setRawMode(false);
            input.pause();
            input.off('data', onData);
            process.stderr.write('\n');
            error ? fail(error) : done(value);
        };
        const onData = (chunk: string) => {
            for (const char of chunk) {
                if (char === '\r' || char === '\n')
                    return finish();
                if (char === '\u0003')
                    return finish(new Error('Cancelled.'));
                if (char === '\u007f' || char === '\b')
                    value = value.slice(0, -1);
                else
                    value += char;
            }
        };
        input.on('data', onData);
    });
}
async function main(argv: string[]): Promise<void> {
    const [command, username, role] = argv;
    const store = new Store(resolve(process.env.SENTINEL_DB ?? 'data/sentinel.db'));
    const auth = new Auth(store);
    try {
        if (command === 'list') {
            for (const user of auth.users())
                console.log(`${user.username}\t${user.role}${user.disabled ? '\tdisabled' : ''}`);
        }
        else if (command === 'create' && username && (role === 'operator' || role === 'viewer')) {
            const password = await readPassword('New password (hidden): ');
            if (process.stdin.isTTY && password !== await readPassword('Repeat password: '))
                throw new Error('Passwords did not match.');
            await auth.createUser(username, role, password);
            console.log(`Created ${role} ${username}.`);
        }
        else if (command === 'passwd' && username) {
            const password = await readPassword('New password (hidden): ');
            if (process.stdin.isTTY && password !== await readPassword('Repeat password: '))
                throw new Error('Passwords did not match.');
            await auth.setPassword(username, password);
            console.log(`Password changed for ${username}. Existing sessions were revoked.`);
        }
        else if (command === 'disable' && username) {
            auth.disableUser(username);
            console.log(`Disabled ${username}.`);
        }
        else if (command === 'revoke' && username) {
            console.log(`Revoked ${auth.revokeSessions(username)} session(s) for ${username}.`);
        }
        else {
            throw new Error('Usage: npm run auth -- list | create <username> <operator|viewer> | passwd <username> | disable <username> | revoke <username>\nSet SENTINEL_DB to the database. The password is prompted (hidden) or read from stdin; it is never accepted as an argument.');
        }
    }
    finally {
        store.close();
    }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : 'Failed.'); process.exitCode = 1; });
}
