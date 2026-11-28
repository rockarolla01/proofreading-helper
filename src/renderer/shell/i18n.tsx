import { createContext, useContext, type ReactNode } from 'react';
import { createTranslator, type MessageKey, type Translator } from '../../shared/i18n/index.js';
import type { AppError } from '../../shared/ipc.js';

const I18nContext = createContext<Translator>(createTranslator('en'));

/** Changing `translator` re-renders every consumer: switching the language needs no restart (§4.1). */
export function I18nProvider({ translator, children }: { translator: Translator; children: ReactNode }) {
  return <I18nContext.Provider value={translator}>{children}</I18nContext.Provider>;
}

export function useI18n(): Translator {
  return useContext(I18nContext);
}

/** The translated text of an error from the main process. */
export function errorText(t: Translator, e: AppError): string {
  return t.t(`error.${e.code}` as MessageKey, e.params);
}
