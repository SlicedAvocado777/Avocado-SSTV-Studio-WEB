import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { I18nProvider } from './i18n';
import { WatermarkSettingsProvider } from './settings';
import { ThemeProvider } from './theme';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <I18nProvider>
        <WatermarkSettingsProvider>
          <App />
        </WatermarkSettingsProvider>
      </I18nProvider>
    </ThemeProvider>
  </StrictMode>,
);
