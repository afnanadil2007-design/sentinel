// Adapted from Growth Engine's numeric tokenization; exact tokens replace JARVIS substring matching.
export function numericTokens(text: string): string[] {
  const matches = text.match(/(?<![\p{L}\p{N}_/])[-+]?\d+(?:,\d{3})*(?:\.\d+)?%?/gu) ?? [];
  return matches.map(token => token.replace(/,/g, ''));
}
export function verifyNumbers(text: string, evidence: string[]): string[] {
  const known = new Set(evidence.flatMap(numericTokens));
  return [...new Set(numericTokens(text).filter(token => !known.has(token)))];
}
export function contradictions(text: string, openCount: number): string[] {
  if (openCount > 0 && /\b(no|zero|none|not any)\b[^.!?]{0,45}\bincident/i.test(text)) return ['The answer denies incidents that the evidence contains.'];
  return [];
}
export function patternViolations(text: string, patterns: RegExp[]): string[] { return patterns.filter(p => p.test(text)).map(p => p.source); }
export function similarity(a: string, b: string): number {
  const shingles = (text: string) => {
    const tokens = text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [];
    return new Set(tokens.slice(0, Math.max(0, tokens.length - 4)).map((_, i) => tokens.slice(i, i + 5).join(' ')));
  };
  const x = shingles(a), y = shingles(b);
  const intersection = [...x].filter(t => y.has(t)).length;
  return x.size + y.size - intersection ? intersection / (x.size + y.size - intersection) : 0;
}
