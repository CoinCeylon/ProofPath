import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { AppIcon } from './icons.js';
import { sinhala } from './sinhala.js';

type Language = 'en' | 'si';
const storageKey = 'proofpath.language';
const LanguageContext = createContext({ language: 'en' as Language, toggle: () => {} });

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>(() =>
    localStorage.getItem(storageKey) === 'si' ? 'si' : 'en',
  );
  useEffect(() => {
    document.documentElement.lang = language;
    localStorage.setItem(storageKey, language);
  }, [language]);
  const toggle = () => setLanguage((current) => current === 'en' ? 'si' : 'en');
  return <LanguageContext.Provider value={{ language, toggle }}>{children}</LanguageContext.Provider>;
}

export function LanguageSwitch() {
  const { language, toggle } = useContext(LanguageContext);
  const english = language === 'en';
  return (
    <button type="button" className="language-switch" onClick={toggle}
      lang={english ? 'si' : 'en'} aria-label={english ? 'සිංහලට මාරු වෙන්න' : 'Switch to English'}>
      <AppIcon name="globe" size={18} />
      {english ? 'සිංහල' : 'English'}
    </button>
  );
}

export type Translate = (source: string | TemplateStringsArray, ...values: (string | number)[]) => string;

export function translator(language: Language): Translate {
  const lookup = (key: string) => language === 'si' && Object.hasOwn(sinhala, key) ? sinhala[key]! : key;
  return (source, ...values) => {
    if (typeof source === 'string') return lookup(source);
    // Translate the sentence before inserting names, counts and other runtime data.
    const key = source.reduce((s, part, i) => s + '{' + (i - 1) + '}' + part);
    return lookup(key).replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)]));
  };
}

const translations = { en: translator('en'), si: translator('si') };

export function useText(): Translate {
  return translations[useContext(LanguageContext).language];
}
