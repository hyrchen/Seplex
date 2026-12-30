import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { appTitle } from './title.js';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <h1>{appTitle}</h1>
    </StrictMode>,
  );
}
