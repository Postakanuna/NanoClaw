import { useState } from 'react';
import SystemView from './views/SystemView';
import InspectView from './views/InspectView';
import EvolveView from './views/EvolveView';
import './App.css';

type Mode = 'SYSTEM' | 'INSPECT' | 'EVOLVE';

export default function App() {
  const [mode, setMode] = useState<Mode>('SYSTEM');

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
