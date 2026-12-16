import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * True when the module at `moduleUrl` is the program being run. Node resolves symlinks in `import.meta.url` but not in
 * `argv[1]`, and an installed release is always run through the `/opt/sentinel/current` symlink, so both sides are resolved.
 */
export function isEntryPoint(moduleUrl: string): boolean {
    const invoked = process.argv[1];
    if (!invoked)
        return false;
    try {
        return moduleUrl === pathToFileURL(realpathSync(invoked)).href;
    }
    catch {
        return false;
    }
}
