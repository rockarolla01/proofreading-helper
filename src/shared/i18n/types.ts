/**
 * A message is a string with named placeholders (`Page {label}`), or plural forms chosen by the `count` param
 * with `Intl.PluralRules` (ARCHITECTURE §4.1). `other` is always required.
 */
export type PluralMessage = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
export type Message = string | PluralMessage;

export type MessageParams = Record<string, string | number>;
