import type { Catalog } from './catalog.js';
import { en, type MessageKey } from './en.js';
import { formatMessage } from './format.js';
import { pseudoCatalog } from './pseudo.js';
import { ru } from './ru.js';
import type { MessageParams } from './types.js';
import { CORE_MESSAGES, coreMessage, type CoreCode, type CoreParams } from '../../core/messages.js';

export type { MessageKey } from './en.js';
export type { Catalog } from './catalog.js';
export type { Message, MessageParams, PluralMessage } from './types.js';
export { formatMessage, placeholders, stripAccessKey } from './format.js';

export interface LocaleInfo {
  /** BCP 47 code. */
  code: string;
  /** The language's own name, shown in the language menu untranslated. */
  name: string;
  catalog: Catalog;
  /** Locale used for plural rules, numbers and dates. */
  intlLocale: string;
  /** Development builds only. */
  devOnly?: boolean;
}

/** The shipped languages. Adding a language = one catalog file + one line here (ARCHITECTURE §4.1). */
export const LOCALES: readonly LocaleInfo[] = [
  { code: 'en', name: 'English', catalog: en, intlLocale: 'en' },
  { code: 'ru', name: 'Русский', catalog: ru, intlLocale: 'ru' },
];

export const PSEUDO_LOCALE = 'qps-ploc';

let pseudo: LocaleInfo | undefined;
function pseudoLocale(): LocaleInfo {
  pseudo ??= { code: PSEUDO_LOCALE, name: 'Pseudo (qps-ploc)', catalog: pseudoCatalog(en), intlLocale: 'en', devOnly: true };
  return pseudo;
}

/** The languages to offer; the pseudo-locale only in development builds. */
export function availableLocales(dev: boolean): LocaleInfo[] {
  return dev ? [...LOCALES, pseudoLocale()] : [...LOCALES];
}

export function findLocale(code: string): LocaleInfo | undefined {
  if (code === PSEUDO_LOCALE) return pseudoLocale();
  return LOCALES.find((l) => l.code === code);
}

/** `'system'` or a locale code. */
export type UiLanguage = string;

/**
 * The locale to show: an explicit setting if it is available, else the best match for the OS preferred
 * languages (exact, then by language: `ru-RU` → `ru`), else English.
 */
export function resolveLocale(setting: UiLanguage, preferred: readonly string[], dev = false): string {
  const available = availableLocales(dev).map((l) => l.code);
  if (setting !== 'system' && available.includes(setting)) return setting;
  for (const p of preferred) {
    const exact = available.find((c) => c.toLowerCase() === p.toLowerCase());
    if (exact) return exact;
    const lang = p.split(/[-_]/)[0]!.toLowerCase();
    const byLang = LOCALES.find((l) => l.code.split('-')[0] === lang);
    if (byLang) return byLang.code;
  }
  return 'en';
}

export interface Translator {
  locale: string;
  t(key: MessageKey, params?: MessageParams): string;
  /** A core refusal, read-only reason or diagnostic (§4.1); an unknown code falls back to the English text. */
  core(code: CoreCode | string, params?: CoreParams, english?: string): string;
  number(n: number): string;
  date(d: Date | number, options?: Intl.DateTimeFormatOptions): string;
}

export function createTranslator(code: string): Translator {
  const info = findLocale(code) ?? LOCALES[0]!;
  const t = (key: MessageKey, params?: MessageParams): string => {
    // A missing string falls back to English, so the app never shows a raw key.
    const msg = info.catalog[key] ?? en[key];
    if (msg === undefined) return key;
    return formatMessage(info.intlLocale, msg, params);
  };
  return {
    locale: info.code,
    t,
    core(c, params = {}, english) {
      const key = `core.${c}` as MessageKey;
      if (key in en) return t(key, params);
      return english ?? (c in CORE_MESSAGES ? coreMessage(c as CoreCode, params) : c);
    },
    number: (n) => new Intl.NumberFormat(info.intlLocale).format(n),
    date: (d, options) => new Intl.DateTimeFormat(info.intlLocale, options).format(d),
  };
}
