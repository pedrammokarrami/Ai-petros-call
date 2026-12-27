import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {consumeUrlToken} from './api.ts';
import './index.css';

consumeUrlToken();
createRoot(document.getElementById('root')!).render(<App />);
