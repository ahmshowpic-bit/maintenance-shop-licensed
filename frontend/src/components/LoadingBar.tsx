import { useEffect, useState } from 'react';
import { currentLoadingProgress } from '@/lib/loadingProgress';
import './loading-bar.css';

/** Normal determinate loading bar: fills once from the inline start (right in RTL),
 *  monotonically, with no back-and-forth oscillation. */
export function LoadingBar({ className = '' }: { className?: string }) {
  const [progress, setProgress] = useState(currentLoadingProgress);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setProgress(currentLoadingProgress());
    }, 100);
    return () => window.clearInterval(timer);
  }, []);
  return <div className={`loading-bar ${className}`} role="progressbar" aria-valuemin={0} aria-valuemax={100}
    aria-valuenow={Math.round(progress)} aria-label="جارٍ التحميل">
    <i style={{ width: `${progress}%` }} />
  </div>;
}
