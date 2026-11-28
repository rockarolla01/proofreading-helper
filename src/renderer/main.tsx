import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { logError } from './shell/api.js';
import { App } from './shell/App.js';
import './styles.css';

window.addEventListener('error', (e) => logError('window error', e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => logError('unhandled rejection', e.reason));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
