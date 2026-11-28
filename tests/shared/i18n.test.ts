import { describe, expect, test } from 'vitest';
import { CORE_MESSAGES, coreMessage, type CoreCode } from '../../src/core/messages.js';
import { en } from '../../src/shared/i18n/en.js';
import {
  availableLocales,
  createTranslator,
  formatMessage,
  LOCALES,
  placeholders,
  PSEUDO_LOCALE,
  resolveLocale,
  stripAccessKey,
  type Message,
  type MessageKey,
} from '../../src/shared/i18n/index.js';
import { pseudoString } from '../../src/shared/i18n/pseudo.js';

const forms = (m: Message): string[] => (typeof m === 'string' ? [m] : Object.values(m));
const placeholderSet = (m: Message): string[] => [...new Set(forms(m).flatMap(placeholders))].sort();
const accessKeys = (m: Message): number => forms(m).reduce((n, f) => n + (f.replace(/&&/g, '').match(/&(?![#\w]+;)/g)?.length ?? 0), 0);

describe('catalogs (ARCHITECTURE §4.1)', () => {
  const keys = Object.keys(en).sort();

  for (const locale of LOCALES) {
    describe(locale.code, () => {
      test('has exactly the English keys', () => {
        expect(Object.keys(locale.catalog).sort()).toEqual(keys);
      });

      test('uses the same placeholders per key', () => {
        for (const k of keys as MessageKey[]) {
          expect([k, placeholderSet(locale.catalog[k])]).toEqual([k, placeholderSet(en[k])]);
        }
      });

      test('plural entries cover the plural categories of the locale', () => {
        const categories = new Intl.PluralRules(locale.intlLocale).resolvedOptions().pluralCategories;
        for (const k of keys as MessageKey[]) {
          const m = locale.catalog[k];
          if (typeof m === 'string') continue;
          expect([k, Object.keys(m).sort()]).toEqual([k, [...categories].sort()]);
          for (const f of Object.values(m)) expect([k, f]).toEqual([k, expect.stringContaining('{count}')]);
        }
      });

      test('menu labels keep exactly one access key', () => {
        for (const k of keys as MessageKey[]) {
          if (!k.startsWith('menu.')) continue;
          expect([k, accessKeys(locale.catalog[k])]).toEqual([k, accessKeys(en[k])]);
        }
      });

      test('no empty strings', () => {
        for (const k of keys as MessageKey[]) for (const f of forms(locale.catalog[k])) expect([k, f.trim().length > 0]).toEqual([k, true]);
      });
    });
  }

  test('every core code has a catalog entry with the placeholders the core supplies', () => {
    for (const code of Object.keys(CORE_MESSAGES) as CoreCode[]) {
      const key = `core.${code}` as MessageKey;
      expect([code, key in en]).toEqual([code, true]);
      // The UI text may use fewer params than the English core text (e.g. `{mark}`), never others.
      const supplied = placeholders(CORE_MESSAGES[code]);
      for (const p of placeholderSet(en[key])) expect([code, supplied]).toEqual([code, expect.arrayContaining([p])]);
    }
  });

  test('no core.* key without a core code', () => {
    for (const k of Object.keys(en)) if (k.startsWith('core.')) expect([k, k.slice(5) in CORE_MESSAGES]).toEqual([k, true]);
  });
});

describe('formatter', () => {
  test('placeholders', () => {
    expect(formatMessage('en', 'Page {label} of {count}', { label: 'xiv', count: 3 })).toBe('Page xiv of 3');
    expect(formatMessage('en', 'Missing {x}', {})).toBe('Missing {x}');
  });

  test('numbers use the locale', () => {
    expect(formatMessage('en', '{n}', { n: 12345 })).toBe('12,345');
    expect(formatMessage('ru', '{n}', { n: 12345 })).toBe('12 345');
  });

  test('Russian plurals: one, few, many', () => {
    const t = createTranslator('ru');
    expect([1, 2, 5, 11, 21, 22, 25, 111].map((count) => t.t('status.blocks', { count }))).toEqual([
      '1 абзац',
      '2 абзаца',
      '5 абзацев',
      '11 абзацев',
      '21 абзац',
      '22 абзаца',
      '25 абзацев',
      '111 абзацев',
    ]);
    expect(t.t('status.blocks', { count: 1.5 })).toBe('1,5 абзаца');
  });

  test('English plurals', () => {
    const t = createTranslator('en');
    expect(t.t('status.warnings', { count: 1 })).toBe('1 warning');
    expect(t.t('status.warnings', { count: 0 })).toBe('0 warnings');
    expect(t.t('status.blocks', { count: 3474 })).toBe('3,474 paragraphs');
  });

  test('access keys are stripped outside menus', () => {
    expect(stripAccessKey('&File')).toBe('File');
    expect(stripAccessKey('Save && close')).toBe('Save & close');
  });
});

describe('translator', () => {
  test('core codes are translated, unknown codes fall back to English', () => {
    const ru = createTranslator('ru');
    const params = { element: 'i' };
    expect(ru.core('edit/empty-id-element', params)).toBe('Элемент <i> с id останется пустым — используйте редактор кода.');
    expect(ru.core('xml/something-new', {}, 'Unexpected thing at 3:4')).toBe('Unexpected thing at 3:4');
    expect(createTranslator('en').core('lint/page-order', { label: '3', previous: '4' })).toBe('Page 3 comes after page 4.');
    expect(coreMessage('lint/page-order', { label: '3', previous: '4' })).toBe('Page 3 comes after page 4');
  });

  test('an unknown locale falls back to English', () => {
    expect(createTranslator('xx').t('welcome.newProject')).toBe('New project…');
  });
});

describe('locale resolution', () => {
  test('explicit setting wins when available', () => {
    expect(resolveLocale('ru', ['en-US'])).toBe('ru');
    expect(resolveLocale('de', ['ru-RU'])).toBe('ru');
  });

  test('system: OS preferred languages, by exact code, then by language, else English', () => {
    expect(resolveLocale('system', ['ru-RU', 'en-US'])).toBe('ru');
    expect(resolveLocale('system', ['de-DE', 'en-GB'])).toBe('en');
    expect(resolveLocale('system', ['de-DE', 'fr-FR'])).toBe('en');
    expect(resolveLocale('system', [])).toBe('en');
  });

  test('the pseudo-locale is offered in development builds only', () => {
    expect(availableLocales(false).map((l) => l.code)).toEqual(['en', 'ru']);
    expect(availableLocales(true).map((l) => l.code)).toEqual(['en', 'ru', PSEUDO_LOCALE]);
    expect(resolveLocale(PSEUDO_LOCALE, [], false)).toBe('en');
    expect(resolveLocale(PSEUDO_LOCALE, [], true)).toBe(PSEUDO_LOCALE);
  });
});

describe('pseudo-locale', () => {
  test('accented, bracketed, about 40 % longer; placeholders, access keys, tags and entities kept', () => {
    expect(pseudoString('Page {label}')).toBe('[Þáĝé {label}~~]');
    expect(pseudoString('&File')).toBe('[&Fíĺé~~]');
    expect(pseudoString('Empty <{element}> element &#160;')).toBe('[Éɱþţý <{element}> éĺéɱéñţ &#160;~~~~~]');
  });

  test('every pseudo string differs from English and keeps the placeholders', () => {
    const t = createTranslator(PSEUDO_LOCALE);
    for (const k of Object.keys(en) as MessageKey[]) {
      const m = en[k];
      if (typeof m !== 'string') continue;
      const s = t.t(k);
      expect(s.startsWith('[') && s.endsWith(']')).toBe(true);
      expect(placeholders(s)).toEqual(placeholders(m));
    }
  });
});
