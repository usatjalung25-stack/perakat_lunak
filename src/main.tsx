import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

const MAPS_AUTH_ERROR_CODES = [
  'InvalidKeyMapError',
  'ApiNotActivatedMapError',
  'RefererNotAllowedMapError',
  'InvalidKeyOrUnauthorizedURLMapError',
  'ProjectDeniedMapError',
  'BillingNotEnabledMapError',
  'ExpiredKeyMapError',
  'DeletedApiProjectMapError',
  'ApiTargetBlockedMapError',
  'ApiProjectMapError',
] as const;

type GmpWindowState = Window & {
  gm_authFailure?: () => void;
  __gmpLastAuthErrorCode?: string;
};

let lastMapsErrorType: 'quota' | 'auth' | null = null;
let lastMapsAuthCode = '';

// Google Maps Platform Client-Side Quota & Auth Defense (Tier 1)
(window as unknown as GmpWindowState).gm_authFailure = () => {
  if (lastMapsErrorType === 'auth') {
    window.dispatchEvent(
      new CustomEvent('gmp-auth-error', { detail: { code: lastMapsAuthCode || 'AuthFailure' } }),
    );
    return;
  }
  if (lastMapsErrorType === 'quota') {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    return;
  }
  (window as unknown as GmpWindowState).__gmpLastAuthErrorCode = 'AuthFailure';
  window.dispatchEvent(new CustomEvent('gmp-auth-error', { detail: { code: 'AuthFailure' } }));
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
};

const origError = console.error;
console.error = (...args: unknown[]) => {
  origError.apply(console, args);
  const msg = args.map((a) => String(a)).join(' ');
  if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
    lastMapsErrorType = 'quota';
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    return;
  }
  const matchedAuthCode = MAPS_AUTH_ERROR_CODES.find((code) => msg.includes(code));
  if (matchedAuthCode) {
    lastMapsErrorType = 'auth';
    lastMapsAuthCode = matchedAuthCode;
    (window as unknown as GmpWindowState).__gmpLastAuthErrorCode = matchedAuthCode;
    window.dispatchEvent(
      new CustomEvent('gmp-auth-error', { detail: { code: matchedAuthCode } }),
    );
  }
};

createRoot(document.getElementById('root')!).render(<App />);
