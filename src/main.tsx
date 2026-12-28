import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {consumeUrlToken} from './api.ts';
import './index.css';

consumeUrlToken();
createRoot(document.getElementById('root')!).render(<App />);

// Installable home-screen app: serve the shell from cache when offline.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}
