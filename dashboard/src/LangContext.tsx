import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import { dict, type Lang, type DictKey } from './lang';

interface LangCtx {
  lang: Lang;
  t: (key: DictKey) => string;
  toggle: () => void;
}

const LangContext = createContext<LangCtx>({
  lang: 'en',
  t: (k) => k,
  toggle: () => {},
});

export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Lang>(() => {
    return (localStorage.getItem('nc-lang') as Lang) ?? 'en';
  });

  useEffect(() => {
    localStorage.setItem('nc-lang', lang);
  }, [lang]);

  const t = (key: DictKey): string => dict[lang][key] ?? dict.en[key] ?? key;
  const toggle = () => setLang(l => l === 'en' ? 'ru' : 'en');

  return (
    <LangContext.Provider value={{ lang, t, toggle }}>
      {children}
    </LangContext.Provider>
  );
}

export function useLang(): LangCtx {
  return useContext(LangContext);
}
