import './lib/bench-start';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { loadPrefs } from './lib/prefs';
import './styles.css';
import { mark } from './lib/bench';
import { resolveLanguage, setLanguage } from './i18n';

mark('main_eval');

// 最初の描画の前にテーマを決める (白い画面が一瞬出るのを避ける)
const prefs = loadPrefs();
document.documentElement.dataset.theme = prefs.theme;
// 表示の言語も最初の描画の前に決める (spec 06 D2)
setLanguage(resolveLanguage(prefs.uiLang));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App initialPrefs={prefs} />
  </StrictMode>,
);
