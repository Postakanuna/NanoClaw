import { useState, useEffect } from 'react';
import SystemView from './views/SystemView';
import InspectView from './views/InspectView';
import EvolveView from './views/EvolveView';
import { LangProvider, useLang } from './LangContext';
import './App.css';

type Mode = 'SYSTEM' | 'INSPECT' | 'EVOLVE';
type Theme = 'dark' | 'light';

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    return (localStorage.getItem('nc-theme') as Theme) ?? 'dark';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : '');
    localStorage.setItem('nc-theme', theme);
  }, [theme]);

  const toggle = () => setTheme(t => t === 'dark' ? 'light' : 'dark');
  return [theme, toggle];
}

function AppInner() {
  const [mode, setMode] = useState<Mode>('SYSTEM');
  const [theme, toggleTheme] = useTheme();
  const { lang, t, toggle: toggleLang } = useLang();

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-brand">
          <span className="topbar-dot" />
          <span className="topbar-name">NanoClaw</span>
          <span className="topbar-version">v1.2.13</span>
        </div>
        <nav className="topbar-nav">
          {(['SYSTEM', 'INSPECT', 'EVOLVE'] as Mode[]).map(m => (
            <button
              key={m}
              className={`tab-btn ${mode === m ? 'active' : ''}`}
              onClick={() => setMode(m)}
            >
              {m}
            </button>
          ))}
        </nav>
        <div className="topbar-right">
          <button
            className="lang-toggle"
            onClick={toggleLang}
            title={lang === 'en' ? 'Switch to Russian' : 'Переключить на английский'}
            aria-label="Toggle language"
          >
            {lang === 'en' ? 'RU' : 'EN'}
          </button>
          <button
            className="theme-toggle"
            onClick={toggleTheme}
            title={theme === 'dark' ? t('light_theme') : t('dark_theme')}
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? '☀' : '☾'}
          </button>
          <span className="topbar-agent">andy-eac651e9db77</span>
        </div>
      </header>

      <main className="main-content">
        {mode === 'SYSTEM'  && <SystemView />}
        {mode === 'INSPECT' && <InspectView />}
        {mode === 'EVOLVE'  && <EvolveView />}
      </main>
    </div>
  );
}

export default function App() {
  return (
    <LangProvider>
      <AppInner />
    </LangProvider>
  );
}
