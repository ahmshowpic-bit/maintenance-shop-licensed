import appIcon from '@/assets/app-icon.png';
import './startup-splash.css';
import { LoadingBar } from './LoadingBar';

/** Only mounted while the real startup/settings check is pending. No timer or simulated progress. */
export function StartupSplash() {
  return <div data-startup-splash role="status" aria-live="polite" className="startup-splash">
    <div className="startup-mark" aria-hidden="true"><span className="startup-orbit" /><img src={appIcon} alt="" width={112} height={112} /></div>
    <h1 dir="ltr">FixManager</h1>
    <p>كل تفاصيل شغلك، في مكان واحد</p>
    <LoadingBar className="startup-bar" />
    <span className="sr-only">جارٍ فتح التطبيق بأمان</span>
  </div>;
}
