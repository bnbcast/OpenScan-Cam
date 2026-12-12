import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

// Module-level singleton: beforeinstallprompt is a one-shot event that can
// fire before any hook mounts (mobile shell mounts late behind hydration /
// lock gates). Capturing it here at module load means later-mounted buttons
// (e.g. the Account tab's) still see it. The previous per-hook state missed
// the event and kept a dismissed (single-use) prompt alive, so re-clicking
// threw an unhandled rejection on a dead button.
let singletonPrompt: BeforeInstallPromptEvent | null = null;
let singletonInstalled = false;
let listenersBound = false;
const subscribers = new Set<() => void>();

function notifySubscribers(): void {
  subscribers.forEach((fn) => fn());
}

function bindGlobalListeners(): void {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    singletonPrompt = e as BeforeInstallPromptEvent;
    notifySubscribers();
  });
  window.addEventListener('appinstalled', () => {
    singletonInstalled = true;
    singletonPrompt = null;
    notifySubscribers();
  });
}

bindGlobalListeners();

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

function detectIOS(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = window.navigator.userAgent.toLowerCase();
  // iPadOS >= 13 reports a desktop Macintosh UA; touch points disambiguate.
  return /iphone|ipad|ipod/.test(ua) || (ua.includes('macintosh') && navigator.maxTouchPoints > 1);
}

export function usePWAInstall() {
  const [, setTick] = useState(0);
  const [isIOS] = useState(detectIOS);
  const [initialInstalled] = useState(() => singletonInstalled || detectStandalone());

  useEffect(() => {
    const fn = () => setTick((v) => v + 1);
    subscribers.add(fn);
    fn();
    return () => {
      subscribers.delete(fn);
    };
  }, []);

  const install = async (): Promise<boolean> => {
    const promptEvent = singletonPrompt;
    if (!promptEvent) return false;
    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      // The prompt is single-use either way: never keep it for a second click.
      singletonPrompt = null;
      if (outcome === 'accepted') singletonInstalled = true;
      notifySubscribers();
      return outcome === 'accepted';
    } catch {
      singletonPrompt = null;
      notifySubscribers();
      return false;
    }
  };

  return {
    isInstallable: !!singletonPrompt,
    isInstalled: singletonInstalled || initialInstalled,
    isIOS,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return isOnline;
}
