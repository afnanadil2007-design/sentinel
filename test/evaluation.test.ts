import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
test('evaluation fails a refusal with the wrong Fault status and reason', t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-eval-test-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'evaluation'));
    writeFileSync(join(dir, 'evaluation/scenarios.json'), JSON.stringify([
        { id: 'broken-refusal-fixture', kind: 'tool', tool: 'incident.read', args: { incidentId: 'missing' },
            expectedFault: { status: 403, message: 'Unknown tool. There is no shell, file or arbitrary-fetch tool.' } },
    ]));
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/evaluate.js', import.meta.url))], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    const report = JSON.parse(readFileSync(join(dir, 'evidence/evaluation.json'), 'utf8')) as {
        failed: number;
    };
    assert.equal(report.failed, 1);
});
test('refusal checker fails unexpected exceptions, missing expectations and wrong reasons', async () => {
    const { checkRefusal } = await import('../scripts/evaluate.js');
    const { Fault } = await import('../src/types.js');
    const expected = { status: 403, message: 'Expected refusal' };
    assert.equal(checkRefusal(() => { throw new TypeError('broken fixture'); }, expected).pass, false);
    assert.equal(checkRefusal(() => { throw new Fault(403, 'Different reason'); }, expected).pass, false);
    assert.equal(checkRefusal(() => { throw new Fault(400, expected.message); }, expected).pass, false);
    assert.equal(checkRefusal(() => { throw new Fault(403, expected.message); }, expected).pass, true);
    assert.equal(checkRefusal(() => 'allowed', expected).pass, false);
});

test('missing tool names and malformed numeric fixtures fail instead of earning refusal credit', async () => {
    const { evaluateScenario } = await import('../scripts/evaluate.js');
    const missingTool = JSON.parse(JSON.stringify({
        id: 'missing-tool', kind: 'tool', args: {},
        expectedFault: { status: 403, message: 'Unknown tool. There is no shell, file or arbitrary-fetch tool.' },
    }));
    assert.equal(evaluateScenario(missingTool).pass, false);
    const malformedNumbers = JSON.parse('{"id":"bad-numbers","kind":"verification","text":"123","evidence":[123],"unverified":[]}');
    assert.equal(evaluateScenario(malformedNumbers).pass, false);
});
