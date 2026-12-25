import React from 'react';
import ReactDOM from 'react-dom/client';
import { applyCachedThemeSync } from '@/shared/theme';
import '@/ui/styles.css';
import App from './App';

applyCachedThemeSync();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
