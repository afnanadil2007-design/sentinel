import { Fault, type Action, type ActionArgs } from './types.js';
export function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Fault(400, 'Expected an object.');
  const result = value as Record<string, unknown>;
  if (Object.keys(result).some(key => ['__proto__', 'constructor', 'prototype'].includes(key))) throw new Fault(400, 'Forbidden argument key.');
  return result;
}
export function exactKeys(value: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(value).sort().join(',') !== [...keys].sort().join(',')) throw new Fault(400, `Expected exactly: ${keys.join(', ')}.`);
}
export function string(value: unknown, label: string, max = 500): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Fault(400, `${label} must be nonempty text, at most ${max} characters.`);
  return value;
}
export const ACTION_SCHEMAS = Object.freeze({
  'incident.acknowledge': { type: 'object', required: ['incidentId', 'note'], additionalProperties: false, properties: { incidentId: { type: 'string', maxLength: 100 }, note: { type: 'string', maxLength: 300 } } },
  'monitor.pause': { type: 'object', required: ['monitorId', 'minutes'], additionalProperties: false, properties: { monitorId: { type: 'string', maxLength: 100 }, minutes: { type: 'integer', enum: [5, 15] } } },
});
export function validateAction(action: unknown, raw: unknown): { action: Action; args: ActionArgs } {
  const args = object(raw);
  if (action === 'incident.acknowledge') {
    exactKeys(args, ['incidentId', 'note']);
    return { action, args: { incidentId: string(args.incidentId, 'Incident ID', 100), note: string(args.note, 'Note', 300) } };
  }
  if (action === 'monitor.pause') {
    exactKeys(args, ['monitorId', 'minutes']);
    if (args.minutes !== 5 && args.minutes !== 15) throw new Fault(400, 'Pause duration must be 5 or 15 minutes.');
    return { action, args: { monitorId: string(args.monitorId, 'Monitor ID', 100), minutes: args.minutes } };
  }
  throw new Fault(403, 'Action is outside the fixed registry.');
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
