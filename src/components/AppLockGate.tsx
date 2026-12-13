import React, { useEffect, useState } from 'react';
import { Delete, Lock, ShieldCheck } from 'lucide-react';
import type { Language } from '../types/app';

interface AppLockGateProps {
  expectedPin: string;
  language: Language;
  onUnlock: () => void;
}

export const AppLockGate: React.FC<AppLockGateProps> = ({ expectedPin, language, onUnlock }) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState(false);
  const [fails, setFails] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [nowTick, setNowTick] = useState(0);
  const lockedOut = Date.now() < lockedUntil;

  useEffect(() => {
    if (!lockedOut) return;
    const iv = setInterval(() => setNowTick(Date.now()), 500);
    return () => clearInterval(iv);
  }, [lockedOut]);

  const pushDigit = (d: string) => {
    if (lockedOut || pin.length >= 6) return;
    const next = pin + d;
    setPin(next);
    setError(false);
    if (next === expectedPin) {
      onUnlock();
    } else if (next.length >= expectedPin.length) {
      const nextFails = fails + 1;
      setFails(nextFails);
      setError(true);
      if (nextFails >= 5) {
        setLockedUntil(Date.now() + 30000);
        setPin('');
      } else {
        setTimeout(() => setPin(''), 350);
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#FAFAFA] dark:bg-[#000000] px-6">
      <div className="w-full max-w-xs bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-6 text-center">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-[#0369a1] dark:text-[#a3cfff]">
          <Lock className="w-5 h-5" />
        </div>
        <h2 className="text-lg font-medium text-[#040404] dark:text-[#f9f8f9]">
          {language === 'id' ? 'Brankas Terkunci' : 'Vault Locked'}
        </h2>
        <p className="mt-1 text-xs text-zinc-500 dark:text-[#d6d6d5]">
          {language === 'id'
            ? `Masukkan PIN ${expectedPin.length} digit untuk membuka`
            : `Enter your ${expectedPin.length}-digit PIN to unlock`}
        </p>

        <div className="mt-5 flex items-center justify-center gap-3">
          {Array.from({ length: expectedPin.length }).map((_, idx) => (
            <div
              key={idx}
              className={`h-3.5 w-3.5 rounded-full border transition-colors ${
                idx < pin.length
                  ? error
                    ? 'bg-red-600 border-red-600'
                    : 'bg-[#040404] border-[#040404] dark:bg-[#a3cfff] dark:border-[#a3cfff]'
                  : 'border-zinc-300 dark:border-[#333333]'
              }`}
            />
          ))}
        </div>

        {lockedOut ? (
          <p className="mt-2 text-xs font-medium text-red-600 dark:text-red-400" role="alert">
            {language === 'id'
              ? `Terlalu banyak percobaan. Tunggu ${Math.max(0, Math.ceil((lockedUntil - (nowTick || Date.now())) / 1000))} detik.`
              : `Too many attempts. Wait ${Math.max(0, Math.ceil((lockedUntil - (nowTick || Date.now())) / 1000))}s.`}
          </p>
        ) : error && (
          <p className="mt-2 text-xs font-medium text-red-600 dark:text-red-400" role="alert">
            {language === 'id' ? 'PIN salah. Coba lagi.' : 'Incorrect PIN. Try again.'}
          </p>
        )}

        <div className="mt-6 grid grid-cols-3 gap-2.5">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
            <button
              key={digit}
              type="button"
              disabled={lockedOut}
              onClick={() => pushDigit(digit)}
              className="min-h-[48px] rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-base font-mono font-medium text-[#040404] dark:text-[#f9f8f9] hover:bg-zinc-100 dark:hover:bg-[#161616] active:scale-95 transition-transform"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setPin('');
              setError(false);
            }}
            className="min-h-[48px] rounded-full text-xs font-medium text-zinc-500 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#161616]"
          >
            {language === 'id' ? 'Reset' : 'Clear'}
          </button>
          <button
            type="button"
            disabled={lockedOut}
            onClick={() => pushDigit('0')}
            className="min-h-[48px] rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-base font-mono font-medium text-[#040404] dark:text-[#f9f8f9] hover:bg-zinc-100 dark:hover:bg-[#161616] active:scale-95 transition-transform"
          >
            0
          </button>
          <button
            type="button"
            onClick={() => setPin((p) => p.slice(0, -1))}
            className="min-h-[48px] flex items-center justify-center rounded-full text-zinc-600 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#161616]"
            aria-label="Backspace"
          >
            <Delete className="w-5 h-5" />
          </button>
        </div>

        <div className="mt-5 flex items-center justify-center gap-1.5 text-[11px] text-zinc-500 dark:text-[#d6d6d5]">
          <ShieldCheck className="w-3.5 h-3.5 text-[#0369a1] dark:text-[#a3cfff]" />
          <span>{language === 'id' ? 'PIN Lokal Offline' : 'Offline Local Security'}</span>
        </div>
      </div>
    </div>
  );
};
