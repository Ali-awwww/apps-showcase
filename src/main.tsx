import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './lib/firebase.ts';
import './index.css';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // SPEC-DELUSER-FIX2 §5 slice 2 — do not swallow registration
    // failure silently: log it (registration failure must not block
    // the app, and nothing is surfaced to the user).
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('[apps-showcase] service worker registration failed', err);
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
