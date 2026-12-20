import { render } from 'preact';
import { StoreProvider } from './lib/store.tsx';
import { App } from './App.tsx';
import './styles.css';

render(
  <StoreProvider>
    <App />
  </StoreProvider>,
  document.getElementById('app')!,
);
