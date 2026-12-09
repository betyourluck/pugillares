// 開いているメモの残り時間。1 秒ごとに描くだけで、消すかどうかは決めない (決めるのは Rust — spec 01 D13)
import { useEffect, useState } from 'react';
import { formatRemaining, urgencyOf } from '../lib/time';

export function Countdown({ expiresAt }: { expiresAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [expiresAt]);
  const left = expiresAt - now;
  return (
    <span className={`countdown ${urgencyOf(left)}`} title="作成時刻から数えた残り時間">
      {formatRemaining(left)}
    </span>
  );
}
