import type { Message, MessageParams } from './types.js';

const pluralRules = new Map<string, Intl.PluralRules>();

function pluralRule(locale: string): Intl.PluralRules {
  let r = pluralRules.get(locale);
  if (!r) {
    r = new Intl.PluralRules(locale);
    pluralRules.set(locale, r);
  }
  return r;
}

/** Placeholder names used in a message string, in order of first appearance. */
export function placeholders(text: string): string[] {
  const names: string[] = [];
  for (const m of text.matchAll(/\{(\w+)\}/g)) if (!names.includes(m[1]!)) names.push(m[1]!);
  return names;
}

/**
 * Format a message (ARCHITECTURE §4.1): pick the plural form for `params.count` with `Intl.PluralRules`, then
 * replace `{name}` placeholders. Numbers are formatted with `Intl.NumberFormat`. An unknown placeholder is
 * left as it is, so a missing param is visible instead of silently dropped.
 */
export function formatMessage(locale: string, message: Message, params: MessageParams = {}): string {
  let text: string;
  if (typeof message === 'string') text = message;
  else {
    const n = Number(params.count ?? 0);
    text = message[pluralRule(locale).select(n)] ?? message.other;
  }
  return text.replace(/\{(\w+)\}/g, (m, name: string) => {
    const v = params[name];
    if (v === undefined) return m;
    return typeof v === 'number' ? new Intl.NumberFormat(locale).format(v) : v;
  });
}

/** A menu label without its access-key marker: `&File` → `File`, `&&` → `&`. */
export function stripAccessKey(label: string): string {
  return label.replace(/&(&?)/g, '$1');
}
