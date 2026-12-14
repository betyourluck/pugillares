// 画面側のタイトルバーの窓のボタン (spec 01 D19)。Windows だけ描く — Mac は OS の赤・黄・緑を残す。
// 絵は SVG を直に書く (起動の束に部品を足さない — spec 01 D9)
import { useEffect, useState } from 'react';
import { api } from '../lib/tauri';
import { t } from '../i18n';
import type { Platform } from '../lib/platform';

export function WindowControls({ platform }: { platform: Platform }) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (platform === 'mac') return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    const sync = () =>
      void api
        .isMaximized()
        .then((m) => alive && setMaximized(m))
        .catch(() => {});
    sync();
    void api
      .onResized(sync)
      .then((u) => (alive ? (unlisten = u) : u()))
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [platform]);

  if (platform === 'mac') return null;

  return (
    <div className="window-controls">
      <button className="wc-btn" title={t('window.minimize')} aria-label={t('window.minimize')} onClick={() => void api.minimizeWindow()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0 5.5h10" stroke="currentColor" />
        </svg>
      </button>
      <button
        className="wc-btn"
        title={maximized ? t('window.restore') : t('window.maximize')}
        aria-label={maximized ? t('window.restore') : t('window.maximize')}
        onClick={() => void api.toggleMaximizeWindow()}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          {maximized ? (
            <>
              <rect x="0.5" y="2.5" width="7" height="7" stroke="currentColor" />
              <path d="M2.5 2.5v-2h7v7h-2" stroke="currentColor" />
            </>
          ) : (
            <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" />
          )}
        </svg>
      </button>
      <button className="wc-btn wc-close" title={t('window.close')} aria-label={t('window.close')} onClick={() => void api.closeWindow()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" />
        </svg>
      </button>
    </div>
  );
}
