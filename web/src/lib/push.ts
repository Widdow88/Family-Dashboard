import { api } from './api.ts';

/** Mitteilungen in der Dashboard-App (Web-Push). Geht nur über HTTPS, auf dem iPhone nur als App vom Home-Bildschirm. */

export type PushSupport = 'ok' | 'needs-https' | 'needs-homescreen' | 'unsupported' | 'denied';

export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function pushSupport(): PushSupport {
  if (!window.isSecureContext) return 'needs-https';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return isIos() && !isStandalone() ? 'needs-homescreen' : 'unsupported';
  }
  if (isIos() && !isStandalone()) return 'needs-homescreen';
  if (Notification.permission === 'denied') return 'denied';
  return 'ok';
}

/** Kurzer Technik-Hinweis für die Fehlersuche, z. B. „https ✓ · Home-Bildschirm ✗ · Push ✓ · Erlaubnis: default“ */
export function pushDiagnostics(): string {
  const yes = (v: boolean) => (v ? '✓' : '✗');
  const permission = 'Notification' in window ? Notification.permission : '–';
  return `${location.host} · https ${yes(window.isSecureContext)} · Home-Bildschirm ${yes(isStandalone())} · Push ${yes('PushManager' in window)} · Erlaubnis: ${permission}`;
}

export function registerServiceWorker(): void {
  if (window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

async function registration(): Promise<ServiceWorkerRegistration> {
  registerServiceWorker();
  return navigator.serviceWorker.ready;
}

/** Ist dieses Gerät gerade für Mitteilungen angemeldet? */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'ok') return null;
  try {
    return await (await registration()).pushManager.getSubscription();
  } catch {
    return null;
  }
}

function keyBytes(base64url: string): Uint8Array {
  const b64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Einschalten: Erlaubnis fragen (muss direkt aus einem Tippen kommen), Abo anlegen, beim Server melden. */
export async function enablePush(publicKey: string): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Mitteilungen wurden nicht erlaubt. Das lässt sich in den Einstellungen des Geräts ändern.');
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) as BufferSource });
  await api.post('/api/me/push', sub.toJSON());
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await api.del('/api/me/push', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}
