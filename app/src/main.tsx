import '@fontsource-variable/familjen-grotesk/index.css';
import '@fontsource-variable/spline-sans-mono/index.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

// Publishing a new version removes the files of the old one. A tab that is still open then can't load its next page,
// so load the new version. Once a minute at most, in case the file is missing for another reason.
window.addEventListener('vite:preloadError', () => {
  const last = Number(sessionStorage.getItem('netroom.reloaded') ?? 0);
  if (Date.now() - last < 60_000) return;
  sessionStorage.setItem('netroom.reloaded', String(Date.now()));
  window.location.reload();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
