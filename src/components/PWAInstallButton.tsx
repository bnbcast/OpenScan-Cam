import React, { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Download, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import type { Language } from '../types/app';

export const PWAInstallButton: React.FC<{ language: Language; compact?: boolean }> = ({
  language,
  compact = false,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    if (!showGuide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowGuide(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showGuide]);

  // Inside the Capacitor APK there is no browser install flow (and no
  // beforeinstallprompt): the button would only open a guide to a browser
  // menu that doesn't exist in the WebView. Hide it entirely.
  if (isInstalled || Capacitor.isNativePlatform()) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        disabled={installing}
        onClick={async () => {
          if (installing) return;
          setInstalling(true);
          try {
            await install();
          } finally {
            setInstalling(false);
          }
        }}
        className={`inline-flex items-center justify-center gap-2 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] font-medium hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 min-h-[44px] ${
          compact ? 'px-4 py-2 text-xs' : 'px-5 py-2.5 text-sm'
        }`}
      >
        <Download className="w-4 h-4" />
        {language === 'id' ? 'Pasang Aplikasi' : 'Install App'}
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className={`inline-flex items-center justify-center gap-2 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] font-medium hover:bg-zinc-50 dark:hover:bg-[#121212] transition-colors whitespace-nowrap shrink-0 min-h-[44px] ${
          compact ? 'px-4 py-2 text-xs' : 'px-5 py-2.5 text-sm'
        }`}
      >
        <Smartphone className="w-4 h-4" />
        {language === 'id' ? 'Pasang Aplikasi' : 'Install App'}
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-label={language === 'id' ? 'Pasang OpenScan' : 'Install OpenScan'}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowGuide(false);
          }}
        >
          <div className="w-full max-w-sm bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-medium text-[#040404] dark:text-[#f9f8f9]">
                {language === 'id' ? 'Pasang OpenScan' : 'Install OpenScan'}
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-zinc-500 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#161616]"
                aria-label={language === 'id' ? 'Tutup' : 'Close'}
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="mt-3 text-sm text-zinc-600 dark:text-[#d6d6d5] leading-relaxed whitespace-pre-line">
              {isIOS
                ? language === 'id'
                  ? '1. Ketuk tombol Bagikan (Share) di Safari.\n2. Pilih Tambahkan ke Layar Utama.'
                  : '1. Tap the Share button in Safari.\n2. Choose Add to Home Screen.'
                : language === 'id'
                  ? 'Buka menu browser Anda lalu pilih "Install App" atau "Tambahkan ke Layar Utama" untuk mode offline penuh.'
                  : 'Open your browser menu and select "Install App" or "Add to Home Screen" for full standalone offline access.'}
            </p>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-5 w-full min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium"
            >
              {language === 'id' ? 'Mengerti' : 'Got it'}
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC<{ language: Language }> = ({ language }) => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="no-print fixed bottom-[calc(4.5rem+var(--sab))] left-4 z-40 flex items-center gap-2 border border-zinc-200 dark:border-[#1d1d1d] bg-[#040404] dark:bg-[#0b0b0b] text-[#f9f8f9] px-3.5 py-2 text-xs font-medium shadow-lg">
      <WifiOff className="w-3.5 h-3.5 text-[#a3cfff] shrink-0" />
      <span>
        {language === 'id'
          ? 'Mode Offline — Brankas lokal aktif'
          : 'Offline Mode — Local vault active'}
      </span>
    </div>
  );
};
