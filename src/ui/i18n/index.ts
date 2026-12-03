// i18n setup (spec §14). Each screen owns a namespace: locales/<lang>/<namespace>.json.
// Adding a file is enough; it is picked up here at build time.
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

export type Language = 'he' | 'en';
export const LANGUAGES: readonly Language[] = ['he', 'en'];

const files = import.meta.glob<Record<string, unknown>>('./locales/*/*.json', { eager: true, import: 'default' });

const resources: Record<string, Record<string, Record<string, unknown>>> = {};
for (const [path, content] of Object.entries(files)) {
  const m = /\.\/locales\/(\w+)\/([\w-]+)\.json$/.exec(path);
  if (!m) continue;
  const [, lang, ns] = m as unknown as [string, string, string];
  (resources[lang] ??= {})[ns] = content;
}

void i18n.use(initReactI18next).init({
  resources,
  lng: 'he',
  fallbackLng: 'en',
  defaultNS: 'common',
  ns: Object.keys(resources.he ?? {}),
  interpolation: { escapeValue: false },
  returnNull: false,
});

/** Switches language and flips the page direction without a reload (spec §14). */
export function applyLanguage(lang: Language): void {
  void i18n.changeLanguage(lang);
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
}

export default i18n;
