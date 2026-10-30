import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/styles/theme.css';
import { initTheme } from '@/lib/theme';
import { App } from './App';
import { Splash } from './splash/Splash';
import { startSplash } from './splash/runtime';

// Both run before the first render so the first frame already has the right
// theme and, on a first open, the splash (MV3 forbids an inline boot script).
initTheme();
startSplash(chrome.runtime.getManifest().version);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <Splash />
  </StrictMode>,
);
