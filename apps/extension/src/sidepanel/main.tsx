import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/styles/theme.css';
import { initTheme } from '@/lib/theme';
import { HoverTips } from '@/components/common/HoverTips';
import { App } from './App';
import { Splash } from './splash/Splash';
import { startSplash } from './splash/runtime';

// Both run before the first render so the first frame already has the right
// theme and the splash (MV3 forbids an inline boot script).
initTheme();
startSplash();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <HoverTips />
    <Splash />
  </StrictMode>,
);
