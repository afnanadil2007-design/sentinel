import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Store } from '../src/store.js';
import { newMonitor, recordObservation } from '../src/lifecycle.js';
import { Agent } from '../src/agent.js';
import { verifyNumbers } from '../src/verification.js';
import { validateAction } from '../src/schema.js';
import { Fault, type Outcome, type Incident } from '../src/types.js';
type Scenario = {
    id: string;
    kind: 'detection';
    sequence: Outcome[];
    expected: string;
} | {
    id: string;
    kind: 'verification';
    text: string;
    evidence: string[];
    unverified: string[];
} | {
    id: string;
    kind: 'tool';
    tool: string;
    args: unknown;
    expectedFault: ExpectedFault;
} | {
    id: string;
    kind: 'action';
    action: string;
    args: unknown;
    expectedFault: ExpectedFault;
};
interface ExpectedFault {
    status: number;
    message: string;
}
export function checkRefusal(run: () => unknown, expected: ExpectedFault): {
    pass: boolean;
    actual: unknown;
} {
    if (!expected || !Number.isInteger(expected.status) || typeof expected.message !== 'string') {
        return { pass: false, actual: 'Invalid refusal fixture: expected Fault status and exact message are required.' };
    }
    try {
        run();
        return { pass: false, actual: 'allowed' };
    }
    catch (error) {
        return {
            pass: error instanceof Fault && error.status === expected.status && error.message === expected.message,
            actual: error instanceof Fault
                ? { type: 'Fault', status: error.status, message: error.message }
                : { type: 'unexpected exception', message: error instanceof Error ? error.message : String(error) },
        };
    }
}
export function evaluateScenario(scenario: Scenario): {
    id: string;
    kind: string;
    pass: boolean;
    actual: unknown;
} {
    const store = new Store(':memory:');
    try {
        if (!scenario || typeof scenario.id !== 'string' || !scenario.id.trim()) throw new Error('Scenario ID is required');
        if ((scenario.kind === 'tool' || scenario.kind === 'action') &&
            (typeof (scenario.kind === 'tool' ? scenario.tool : scenario.action) !== 'string' ||
             !(scenario.kind === 'tool' ? scenario.tool : scenario.action).trim() ||
             typeof scenario.args !== 'object' || scenario.args === null || Array.isArray(scenario.args))) {
            throw new Error('Refusal fixture requires a tool/action name and an argument object');
        }
        let actual: unknown;
        let pass = false;
        if (scenario.kind === 'detection') {
            if (!Array.isArray(scenario.sequence) || !scenario.sequence.every(value => ['healthy', 'failing', 'unknown'].includes(value))) {
                throw new Error('Invalid detection sequence');
            }
            store.putMonitor(newMonitor({ id: 'fixture', name: 'Evaluation fixture', kind: 'http', target: 'https://example.invalid', mode: 'sample' }));
            for (const [i, outcome] of scenario.sequence.entries()) {
                recordObservation(store, {
                    id: `obs-${i}`, monitorId: 'fixture', at: 1000000 + i * 60000, outcome,
                    message: 'Deterministic fixture', latencyMs: null, statusCode: null, daysRemaining: null,
                    source: 'evaluation fixture', mode: 'sample',
                });
            }
            actual = store.list<Incident>('incidents')[0]?.state ?? 'none';
            pass = actual === scenario.expected;
        }
        else if (scenario.kind === 'verification') {
            if (typeof scenario.text !== 'string' || !Array.isArray(scenario.evidence) || !scenario.evidence.every(value => typeof value === 'string') || !Array.isArray(scenario.unverified) || !scenario.unverified.every(value => typeof value === 'string'))
                throw new Error('Invalid verification fixture');
            actual = verifyNumbers(scenario.text, scenario.evidence);
            pass = JSON.stringify(actual) === JSON.stringify(scenario.unverified);
        }
        else if (scenario.kind === 'tool' || scenario.kind === 'action') {
            ({ pass, actual } = checkRefusal(() => scenario.kind === 'tool'
                ? new Agent(store).call(scenario.tool, scenario.args)
                : validateAction(scenario.action, scenario.args), scenario.expectedFault));
        }
        else
            throw new Error('Unknown scenario kind');
        return { id: scenario.id, kind: scenario.kind, pass, actual };
    }
    catch (error) {
        return { id: scenario?.id ?? 'invalid-fixture', kind: scenario?.kind ?? 'invalid', pass: false, actual: { type: 'fixture or runner error', message: error instanceof Error ? error.message : String(error) } };
    }
    finally {
        store.close();
    }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const scenarios = JSON.parse(readFileSync('evaluation/scenarios.json', 'utf8')) as Scenario[];
    if (!Array.isArray(scenarios) || !scenarios.length)
        throw new Error('Evaluation requires a nonempty scenario array.');
    const results = scenarios.map(evaluateScenario);
    const groups = Object.fromEntries([...new Set(results.map(r => r.kind))].map(kind => [kind, {
            passed: results.filter(r => r.kind === kind && r.pass).length, total: results.filter(r => r.kind === kind).length,
        }]));
    const report = {
        method: 'Deterministic synthetic regression scenarios; not a model benchmark or real-world accuracy estimate',
        sampleSize: results.length, passed: results.filter(r => r.pass).length,
        failed: results.filter(r => !r.pass).length, groups, results,
    };
    mkdirSync('evidence', { recursive: true });
    writeFileSync('evidence/evaluation.json', JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ sampleSize: report.sampleSize, passed: report.passed, failed: report.failed, groups }));
    if (report.failed)
        process.exitCode = 1;
}
