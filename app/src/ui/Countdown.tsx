// 開いているメモの残り時間。1 秒ごとに描くだけで、消すかどうかは決めない (決めるのは Rust — spec 01 D13)
import { useEffect, useState } from 'react';
import { formatRemaining, urgencyOf } from '../lib/time';
import { t } from '../i18n';

/** expiresAt が null なら期限なし (固定で期限なし — spec 01 D38)。毎秒は描かない */
export function Countdown({ expiresAt }: { expiresAt: number | null }) {
  if (expiresAt === null) {
    return (
      <span className="countdown normal" title={t('countdown.noExpiryTitle')}>
        {t('countdown.noExpiry')}
      </span>
    );
  }
  return <Ticking expiresAt={expiresAt} />;
}

function Ticking({ expiresAt }: { expiresAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [expiresAt]);
  const left = expiresAt - now;
  return (
    <span className={`countdown ${urgencyOf(left)}`} title={t('countdown.title')}>
      {formatRemaining(left)}
    </span>
  );
}
