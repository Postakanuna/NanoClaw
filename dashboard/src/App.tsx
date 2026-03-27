import { useState, useEffect } from 'react';
import SystemView from './views/SystemView';
import InspectView from './views/InspectView';
import EvolveView from './views/EvolveView';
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

export default function App() {
  const [mode, setMode] = useState<Mode>('SYSTEM');
  const [theme, toggleTheme] = useTheme();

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
            className="theme-toggle"
            onClick={toggleTheme}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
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
