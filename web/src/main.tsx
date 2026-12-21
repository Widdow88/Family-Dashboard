import { render } from 'preact';
import { StoreProvider } from './lib/store.tsx';
import { App } from './App.tsx';
import { registerServiceWorker } from './lib/push.ts';
import './styles.css';

// Für Mitteilungen in der App (nur über HTTPS möglich)
registerServiceWorker();

render(
  <StoreProvider>
    <App />
  </StoreProvider>,
  document.getElementById('app')!,
);
