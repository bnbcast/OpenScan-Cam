import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Bell,
  Camera,
  CheckCircle2,
  Cloud,
  Copy,
  Gift,
  GraduationCap,
  HelpCircle,
  Lock,
  MessageSquarePlus,
  Moon,
  RefreshCw,
  Share2,
  Shield,
  Sliders,
  Smartphone,
  Sun,
  Trash2,
} from 'lucide-react';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { clearAllVaultData, clearCacheOnly, getStorageStats } from '../db/indexedDb';
import { TOOL_CATALOG, UI_TEXT } from '../i18n/translations';
import { formatBytes } from '../services/imageEngine';
import { benchmarkWorkerSpeed } from '../services/scanWorkerClient';
import type {
  AccountState,
  AppSettings,
  BuildFlavor,
  FilterPreset,
  PaperSize,
  ScanOrientation,
  ScanPageMode,
  ScanQuality,
} from '../types/app';

interface AccountViewProps {
  account: AccountState;
  settings: AppSettings;
  docCount: number;
  onUpdateAccount: (next: AccountState) => Promise<void>;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
  onVaultCleared: () => Promise<void>;
  onOpenLanding: () => void;
  onToast: (msg: string) => void;
}

export const AccountView: React.FC<AccountViewProps> = ({
  account,
  settings,
  docCount,
  onUpdateAccount,
  onUpdateSettings,
  onVaultCleared,
  onOpenLanding,
  onToast,
}) => {
  const lang = settings.language;
  const [storageStats, setStorageStats] = useState({ vaultBytes: 0, cacheBytes: 0, docCount });
  const [eduInput, setEduInput] = useState(account.eduEmail || '');
  const [feedbackCat, setFeedbackCat] = useState<'rekomendasi' | 'kritik' | 'bug'>('kritik');
  const [feedbackText, setFeedbackText] = useState('');
  const [confirmClearVault, setConfirmClearVault] = useState(false);
  const [showFaq, setShowFaq] = useState(false);
  const [benchResult, setBenchResult] = useState<{ elapsedMs: number; recommendedQuality: ScanQuality } | null>(null);
  const [benching, setBenching] = useState(false);

  const refreshStats = () => {
    getStorageStats().then(setStorageStats);
  };

  useEffect(() => {
    refreshStats();
  }, [docCount]);

  const todayKey = new Date().toISOString().slice(0, 10);
  const checkedInToday = account.lastCheckinDate === todayKey;
  const isAdFreeActive = !!(account.adFreeUntil && account.adFreeUntil > Date.now());

  const redeemAdFree = async (days: number, cost: number) => {
    if (account.saldo < cost) {
      onToast(lang === 'id' ? 'Saldo poin belum cukup.' : 'Insufficient Saldo points.');
      return;
    }
    const baseTime = isAdFreeActive && account.adFreeUntil ? account.adFreeUntil : Date.now();
    const until = baseTime + days * 86400000;
    await onUpdateAccount({
      ...account,
      saldo: account.saldo - cost,
      adFreeUntil: until,
      ledger: [
        {
          id: `led-${Date.now()}`,
          actionType: 'redeem_adfree',
          label: `Ad-Free Pass (${days}d)`,
          pointsDelta: -cost,
          createdAt: Date.now(),
        },
        ...account.ledger,
      ],
    });
    onToast(lang === 'id' ? `Bebas iklan aktif ${days} hari!` : `Ad-Free Pass active for ${days} day(s)!`);
  };

  return (
    <div className="space-y-6">
      {/* CARD 1: Account Details & Cloud Sync */}
      <section className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9]">
              {account.displayName}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-[#d6d6d5] font-mono">
              {account.email} · {settings.buildFlavor.toUpperCase()} Flavor
            </p>
          </div>
          <button
            type="button"
            onClick={async () => {
              await onUpdateAccount({ ...account, lastSyncedAt: Date.now() });
              onToast(lang === 'id' ? 'Sinkronisasi simulasi selesai.' : 'Simulated cloud sync complete.');
            }}
            className="min-h-[40px] px-4 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {lang === 'id' ? 'Sinkron' : 'Sync Now'}
          </button>
        </div>

        <div className="border-t border-zinc-200 dark:border-[#1d1d1d] pt-3.5 space-y-3">
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-[#d6d6d5]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#040404] dark:text-[#f9f8f9]">
              <Cloud className="w-4 h-4 text-[#0369a1] dark:text-[#a3cfff]" />
              {UI_TEXT.account.cloudSync[lang]}
            </span>
            <span className="font-mono">
              {account.lastSyncedAt
                ? new Date(account.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : lang === 'id'
                  ? 'Belum sinkron'
                  : 'Not synced'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] p-3.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#040404] dark:text-[#f9f8f9]">Google Drive</p>
                <p className="text-[11px] text-zinc-500 dark:text-[#d6d6d5] truncate">
                  {account.googleConnected ? account.googleEmail : lang === 'id' ? 'Tidak terhubung' : 'Disconnected'}
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  onUpdateAccount({ ...account, googleConnected: !account.googleConnected })
                }
                className={`min-h-[36px] px-3.5 rounded-full text-xs font-medium whitespace-nowrap border ${
                  account.googleConnected
                    ? 'border-[#0369a1] dark:border-[#a3cfff] text-[#0369a1] dark:text-[#a3cfff] bg-white dark:bg-[#0b0b0b]'
                    : 'border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] text-zinc-700 dark:text-[#d6d6d5]'
                }`}
              >
                {account.googleConnected
                  ? lang === 'id'
                    ? 'Terhubung'
                    : 'Connected'
                  : lang === 'id'
                    ? 'Hubungkan'
                    : 'Connect'}
              </button>
            </div>

            <div className="border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] p-3.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#040404] dark:text-[#f9f8f9]">Microsoft OneDrive</p>
                <p className="text-[11px] text-zinc-500 dark:text-[#d6d6d5] truncate">
                  {account.microsoftConnected ? account.microsoftEmail : lang === 'id' ? 'Tidak terhubung' : 'Disconnected'}
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  onUpdateAccount({ ...account, microsoftConnected: !account.microsoftConnected })
                }
                className={`min-h-[36px] px-3.5 rounded-full text-xs font-medium whitespace-nowrap border ${
                  account.microsoftConnected
                    ? 'border-[#0369a1] dark:border-[#a3cfff] text-[#0369a1] dark:text-[#a3cfff] bg-white dark:bg-[#0b0b0b]'
                    : 'border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] text-zinc-700 dark:text-[#d6d6d5]'
                }`}
              >
                {account.microsoftConnected
                  ? lang === 'id'
                    ? 'Terhubung'
                    : 'Connected'
                  : lang === 'id'
                    ? 'Hubungkan'
                    : 'Connect'}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-4 pt-1 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoSync}
                onChange={(e) => onUpdateSettings({ ...settings, autoSync: e.target.checked })}
                className="accent-[#040404] dark:accent-[#a3cfff]"
              />
              {lang === 'id' ? 'Sinkron Otomatis' : 'Auto Sync'}
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.wifiOnlySync}
                onChange={(e) => onUpdateSettings({ ...settings, wifiOnlySync: e.target.checked })}
                className="accent-[#040404] dark:accent-[#a3cfff]"
              />
              {lang === 'id' ? 'Hanya Wi-Fi' : 'Wi-Fi Only Sync'}
            </label>
          </div>
        </div>
      </section>

      {/* CARD 2: Saldo, Tasks & Education Plan */}
      <section className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-xs text-zinc-500 dark:text-[#d6d6d5]">
              {UI_TEXT.account.saldoCard[lang]}
            </p>
            <p className="text-2xl font-mono font-medium text-[#040404] dark:text-[#f9f8f9] mt-0.5">
              {account.saldo} <span className="text-xs font-sans font-medium text-[#0369a1] dark:text-[#a3cfff]">PTS</span>
            </p>
          </div>
          <button
            type="button"
            disabled={checkedInToday}
            onClick={async () => {
              await onUpdateAccount({
                ...account,
                saldo: account.saldo + 25,
                lastCheckinDate: todayKey,
                ledger: [
                  { id: `led-${Date.now()}`, actionType: 'daily_checkin', label: 'Daily Check-in', pointsDelta: 25, createdAt: Date.now() },
                  ...account.ledger,
                ],
              });
              onToast('+25 PTS Daily Check-in!');
            }}
            className="min-h-[44px] px-4 rounded-full bg-[#040404] dark:bg-[#ededed] disabled:bg-zinc-200 dark:disabled:bg-[#1a1a1a] disabled:text-zinc-500 text-[#f9f8f9] dark:text-[#040404] text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Gift className="w-4 h-4" />
            {checkedInToday
              ? lang === 'id'
                ? 'Sudah Check-in'
                : 'Checked In'
              : 'Check-in +25'}
          </button>
        </div>

        {isAdFreeActive && account.adFreeUntil && (
          <div className="border border-[#0369a1]/40 dark:border-[#a3cfff]/40 bg-zinc-50 dark:bg-[#000000] px-3.5 py-2.5 text-xs text-[#0369a1] dark:text-[#a3cfff] font-medium">
            {lang === 'id' ? 'Bebas Iklan Aktif hingga:' : 'Ad-Free Pass active until:'}{' '}
            <span className="font-mono">{new Date(account.adFreeUntil).toLocaleDateString()}</span>
          </div>
        )}

        <div className="space-y-2">
          <p className="text-xs font-medium text-zinc-700 dark:text-[#e5e5e4]">
            {lang === 'id' ? 'Tukar Poin untuk Bebas Iklan' : 'Redeem Points for Ad-Free Days'}
          </p>
          <div className="grid grid-cols-3 gap-2">
            {[
              { days: 1, cost: 50, lbl: lang === 'id' ? '1 Hari' : '1 Day' },
              { days: 7, cost: 200, lbl: lang === 'id' ? '1 Minggu' : '1 Week' },
              { days: 30, cost: 500, lbl: lang === 'id' ? '1 Bulan' : '30 Days' },
            ].map((pkg) => (
              <button
                key={pkg.days}
                type="button"
                onClick={() => redeemAdFree(pkg.days, pkg.cost)}
                className="min-h-[52px] border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] hover:border-zinc-400 dark:hover:border-[#3a3a3a] p-2.5 text-center"
              >
                <span className="block text-xs font-medium text-[#040404] dark:text-[#f9f8f9]">{pkg.lbl}</span>
                <span className="block text-[11px] font-mono text-[#0369a1] dark:text-[#a3cfff] mt-0.5">{pkg.cost} PTS</span>
              </button>
            ))}
          </div>
        </div>

        <div className="border-t border-zinc-200 dark:border-[#1d1d1d] pt-3.5 space-y-2.5">
          <p className="text-xs font-medium text-[#040404] dark:text-[#f9f8f9] inline-flex items-center gap-1.5">
            <GraduationCap className="w-4 h-4 text-[#0369a1] dark:text-[#a3cfff]" />
            {lang === 'id' ? 'Paket Edukasi (.ac.id / .sch.id / .edu)' : 'Education Plan (.ac.id / .sch.id / .edu)'}
          </p>
          {account.eduVerified ? (
            <p className="text-xs text-[#0369a1] dark:text-[#a3cfff] inline-flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" />
              {lang === 'id' ? 'Terverifikasi:' : 'Verified:'} {account.eduEmail}
            </p>
          ) : (
            <div className="flex gap-2">
              <input
                value={eduInput}
                onChange={(e) => setEduInput(e.target.value)}
                placeholder="nama@kampus.ac.id"
                className="flex-1 border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-3 py-2 text-xs text-[#040404] dark:text-[#f9f8f9]"
              />
              <button
                type="button"
                onClick={async () => {
                  const ok = /\.(ac\.id|sch\.id|edu)$/i.test(eduInput.trim());
                  if (!ok) {
                    onToast(lang === 'id' ? 'Gunakan email .ac.id, .sch.id, atau .edu' : 'Use an .ac.id, .sch.id, or .edu email');
                    return;
                  }
                  await onUpdateAccount({
                    ...account,
                    eduVerified: true,
                    eduEmail: eduInput.trim(),
                    saldo: account.saldo + 100,
                  });
                  onToast(lang === 'id' ? 'Paket Edukasi aktif (+100 PTS)!' : 'Education Plan verified (+100 PTS)!');
                }}
                className="min-h-[40px] px-4 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium"
              >
                {lang === 'id' ? 'Verifikasi' : 'Verify'}
              </button>
            </div>
          )}
        </div>
      </section>

      {/* CARD 3: Camera HUD, Paper, Security, Widget & Storage */}
      <section className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9] inline-flex items-center gap-1.5">
            <Sliders className="w-4 h-4" />
            {UI_TEXT.account.settingsCard[lang]}
          </h2>
          <PWAInstallButton language={lang} compact />
        </div>

        {/* Theme & Language */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() =>
              onUpdateSettings({ ...settings, theme: settings.theme === 'light' ? 'dark' : 'light' })
            }
            className="min-h-[44px] border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-3.5 flex items-center justify-between text-xs font-medium"
          >
            <span>{lang === 'id' ? 'Tema' : 'Theme'}</span>
            <span className="inline-flex items-center gap-1.5 font-medium text-[#0369a1] dark:text-[#a3cfff]">
              {settings.theme === 'light' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              {settings.theme === 'light' ? 'Light' : 'Dark'}
            </span>
          </button>

          <button
            type="button"
            onClick={() =>
              onUpdateSettings({ ...settings, language: settings.language === 'en' ? 'id' : 'en' })
            }
            className="min-h-[44px] border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-3.5 flex items-center justify-between text-xs font-medium"
          >
            <span>{lang === 'id' ? 'Bahasa' : 'Language'}</span>
            <span className="font-mono font-medium text-[#0369a1] dark:text-[#a3cfff]">
              {settings.language.toUpperCase()}
            </span>
          </button>
        </div>

        {/* Camera HUD Defaults */}
        <div className="bg-zinc-50 dark:bg-[#000000] border border-zinc-200 dark:border-[#1d1d1d] p-3.5 space-y-3">
          <p className="text-xs font-medium inline-flex items-center gap-1.5 text-[#040404] dark:text-[#f9f8f9]">
            <Camera className="w-3.5 h-3.5" />
            {lang === 'id' ? 'Pengaturan Kamera Studio' : 'Pro Camera HUD Defaults'}
          </p>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={settings.scanPageMode}
              onChange={(e) => onUpdateSettings({ ...settings, scanPageMode: e.target.value as ScanPageMode })}
              className="min-h-[38px] border border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] px-2.5 text-xs"
            >
              <option value="single">{lang === 'id' ? 'Default: 1 Halaman' : 'Default: One Page'}</option>
              <option value="multi">{lang === 'id' ? 'Default: Multi-Halaman' : 'Default: Multi-Page'}</option>
            </select>
            <select
              value={settings.scanOrientation}
              onChange={(e) => onUpdateSettings({ ...settings, scanOrientation: e.target.value as ScanOrientation })}
              className="min-h-[38px] border border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] px-2.5 text-xs"
            >
              <option value="auto">{lang === 'id' ? 'Orientasi: Otomatis' : 'Orientation: Auto'}</option>
              <option value="horizontal">Horizontal</option>
              <option value="vertical">Vertical</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <label className="flex items-center justify-between px-1 py-1">
              <span>Kisi (3×3 Grid)</span>
              <input
                type="checkbox"
                checked={settings.showGridKisi}
                onChange={(e) => onUpdateSettings({ ...settings, showGridKisi: e.target.checked })}
                className="accent-[#040404] dark:accent-[#a3cfff]"
              />
            </label>
            <label className="flex items-center justify-between px-1 py-1">
              <span>Suara (Shutter)</span>
              <input
                type="checkbox"
                checked={settings.shutterSoundSuara}
                onChange={(e) => onUpdateSettings({ ...settings, shutterSoundSuara: e.target.checked })}
                className="accent-[#040404] dark:accent-[#a3cfff]"
              />
            </label>
            <label className="flex items-center justify-between px-1 py-1">
              <span>Ukur Rata (Level)</span>
              <input
                type="checkbox"
                checked={settings.showLevelUkurRata}
                onChange={(e) => onUpdateSettings({ ...settings, showLevelUkurRata: e.target.checked })}
                className="accent-[#040404] dark:accent-[#a3cfff]"
              />
            </label>
            <label className="flex items-center justify-between px-1 py-1">
              <span>Auto-Capture</span>
              <input
                type="checkbox"
                checked={settings.autoCaptureSteady}
                onChange={(e) => onUpdateSettings({ ...settings, autoCaptureSteady: e.target.checked })}
                className="accent-[#040404] dark:accent-[#a3cfff]"
              />
            </label>
          </div>
        </div>

        {/* Paper Size, Scan Quality, Default Filter */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div>
            <label className="text-[11px] font-medium text-zinc-500 dark:text-[#d6d6d5] block mb-1">
              {lang === 'id' ? 'Ukuran Kertas' : 'Paper Size'}
            </label>
            <select
              value={settings.defaultPaperSize}
              onChange={(e) => onUpdateSettings({ ...settings, defaultPaperSize: e.target.value as PaperSize })}
              className="w-full min-h-[40px] border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-2.5 text-xs"
            >
              <option value="A4">A4 (210×297mm)</option>
              <option value="F4">F4 / Folio (215×330mm)</option>
              <option value="Letter">Letter</option>
            </select>
          </div>
          <div>
            <label className="text-[11px] font-medium text-zinc-500 dark:text-[#d6d6d5] block mb-1">
              {lang === 'id' ? 'Kualitas Pindai' : 'Scan Quality'}
            </label>
            <select
              value={settings.scanQuality}
              onChange={(e) => onUpdateSettings({ ...settings, scanQuality: e.target.value as ScanQuality })}
              className="w-full min-h-[40px] border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-2.5 text-xs"
            >
              <option value="eco">Eco (2GB RAM Safe)</option>
              <option value="balanced">Balanced</option>
              <option value="hd">HD</option>
            </select>
          </div>
          <div>
            <label className="text-[11px] font-medium text-zinc-500 dark:text-[#d6d6d5] block mb-1">
              {lang === 'id' ? 'Filter Bawaan' : 'Default Filter'}
            </label>
            <select
              value={settings.defaultFilter}
              onChange={(e) => onUpdateSettings({ ...settings, defaultFilter: e.target.value as FilterPreset })}
              className="w-full min-h-[40px] border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-2.5 text-xs"
            >
              <option value="magic">Magic Color</option>
              <option value="original">Original</option>
              <option value="whiteboard">Whiteboard</option>
              <option value="grayscale">Grayscale</option>
              <option value="bw_ink">B&amp;W Ink (Sauvola)</option>
            </select>
          </div>
        </div>

        {/* Toggles */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          <label className="flex items-center justify-between border border-zinc-200 dark:border-[#1d1d1d] px-3 py-2.5">
            <span>{lang === 'id' ? 'Potong Tepi Otomatis' : 'Auto-Crop Edges'}</span>
            <input
              type="checkbox"
              checked={settings.autoCrop}
              onChange={(e) => onUpdateSettings({ ...settings, autoCrop: e.target.checked })}
              className="accent-[#040404] dark:accent-[#a3cfff]"
            />
          </label>
          <label className="flex items-center justify-between border border-zinc-200 dark:border-[#1d1d1d] px-3 py-2.5">
            <span>{lang === 'id' ? 'Salin Teks OCR Otomatis' : 'Auto-Copy Extracted Text'}</span>
            <input
              type="checkbox"
              checked={settings.autoCopyOcr}
              onChange={(e) => onUpdateSettings({ ...settings, autoCopyOcr: e.target.checked })}
              className="accent-[#040404] dark:accent-[#a3cfff]"
            />
          </label>
          <label className="flex items-center justify-between border border-zinc-200 dark:border-[#1d1d1d] px-3 py-2.5">
            <span className="inline-flex items-center gap-1.5">
              <Bell className="w-3.5 h-3.5 text-zinc-500 dark:text-[#d6d6d5]" />
              {lang === 'id' ? 'Notifikasi & Pengingat' : 'Notifications'}
            </span>
            <input
              type="checkbox"
              checked={settings.notificationsEnabled}
              onChange={(e) => onUpdateSettings({ ...settings, notificationsEnabled: e.target.checked })}
              className="accent-[#040404] dark:accent-[#a3cfff]"
            />
          </label>
          <div className="flex items-center justify-between border border-zinc-200 dark:border-[#1d1d1d] px-3 py-2">
            <span>{lang === 'id' ? 'Flavor Build APK' : 'APK Build Flavor'}</span>
            <select
              value={settings.buildFlavor}
              onChange={(e) => onUpdateSettings({ ...settings, buildFlavor: e.target.value as BuildFlavor })}
              className="bg-zinc-100 dark:bg-[#000000] border border-zinc-200 dark:border-[#1d1d1d] px-2 py-1 text-xs font-mono"
            >
              <option value="foss">foss (Pure MIT)</option>
              <option value="play">play (MLKit)</option>
            </select>
          </div>
        </div>

        {/* Device Worker Speed Benchmark */}
        <div className="border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div>
            <p className="font-medium">
              {lang === 'id' ? 'Kalibrasi Kecepatan Worker Perangkat' : 'Device Worker Speed Benchmark'}
            </p>
            <p className="text-[11px] text-zinc-500 dark:text-[#d6d6d5] font-mono tabular-nums">
              {benchResult
                ? `${benchResult.elapsedMs}ms · ${lang === 'id' ? 'Disarankan' : 'Recommended'}: ${benchResult.recommendedQuality.toUpperCase()}`
                : lang === 'id'
                  ? 'Uji pipeline gambar off-thread 512×512 untuk HP RAM 2–3 GB'
                  : 'Test 512×512 off-thread scan pipeline for 2–3 GB RAM phones'}
            </p>
          </div>
          <button
            type="button"
            disabled={benching}
            onClick={async () => {
              setBenching(true);
              try {
                const res = await benchmarkWorkerSpeed();
                setBenchResult(res);
                await onUpdateSettings({ ...settings, scanQuality: res.recommendedQuality });
                onToast(
                  lang === 'id'
                    ? `Benchmark ${res.elapsedMs}ms selesai · Kualitas disetel ke ${res.recommendedQuality.toUpperCase()}`
                    : `Benchmark ${res.elapsedMs}ms done · Quality set to ${res.recommendedQuality.toUpperCase()}`
                );
              } finally {
                setBenching(false);
              }
            }}
            className="px-3.5 py-1.5 rounded-full bg-[#040404] dark:bg-[#ededed] text-white dark:text-[#040404] text-[11px] font-medium disabled:opacity-50"
          >
            {benching
              ? lang === 'id' ? 'Menguji…' : 'Testing…'
              : lang === 'id' ? 'Uji & Kalibrasi' : 'Run Benchmark'}
          </button>
        </div>

        {/* Security & PIN */}
        <div className="border-t border-zinc-200 dark:border-[#1d1d1d] pt-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium inline-flex items-center gap-1.5">
              <Shield className="w-4 h-4 text-[#0369a1] dark:text-[#a3cfff]" />
              {lang === 'id' ? 'Keamanan Kunci PIN Aplikasi' : 'App PIN Lock Security'}
            </span>
            <input
              type="checkbox"
              checked={settings.appLockEnabled}
              onChange={(e) => onUpdateSettings({ ...settings, appLockEnabled: e.target.checked })}
              className="accent-[#040404] dark:accent-[#a3cfff]"
            />
          </div>
          {settings.appLockEnabled && (
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-zinc-400" />
              <input
                type="password"
                maxLength={6}
                value={settings.appPin}
                onChange={(e) => onUpdateSettings({ ...settings, appPin: e.target.value.replace(/\D/g, '') || '1234' })}
                className="w-32 border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-2.5 py-1.5 font-mono text-xs"
              />
              <span className="text-[11px] text-zinc-500 dark:text-[#d6d6d5]">4–6 digit PIN</span>
            </div>
          )}
        </div>

        {/* Widget Addon */}
        <div className="border-t border-zinc-200 dark:border-[#1d1d1d] pt-3.5 space-y-2">
          <p className="text-xs font-medium inline-flex items-center gap-1.5">
            <Smartphone className="w-4 h-4" />
            {lang === 'id' ? 'Addon Widget Beranda' : 'Home Widget Shortcuts'}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {TOOL_CATALOG.slice(0, 6).map((t) => {
              const active = settings.widgetShortcuts.includes(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    const next = active
                      ? settings.widgetShortcuts.filter((x) => x !== t.id)
                      : [...settings.widgetShortcuts, t.id].slice(0, 4);
                    onUpdateSettings({ ...settings, widgetShortcuts: next });
                  }}
                  className={`px-3 py-1.5 rounded-full text-[11px] font-medium transition-colors ${
                    active
                      ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                      : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-zinc-600 dark:text-[#d6d6d5]'
                  }`}
                >
                  {t.label[lang]}
                </button>
              );
            })}
          </div>
        </div>

        {/* Storage */}
        <div className="border-t border-zinc-200 dark:border-[#1d1d1d] pt-3.5 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[#040404] dark:text-[#f9f8f9]">
              {lang === 'id' ? 'Penyimpanan Lokal (IndexedDB)' : 'Local Storage (IndexedDB)'}
            </span>
            <span className="font-mono text-zinc-500 dark:text-[#d6d6d5]">
              Vault {formatBytes(storageStats.vaultBytes)} · Cache {formatBytes(storageStats.cacheBytes)}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                await clearCacheOnly();
                refreshStats();
                onToast(lang === 'id' ? 'Cache sementara dibersihkan (Brankas aman).' : 'Temp cache cleared (Vault untouched).');
              }}
              className="min-h-[40px] px-4 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-xs font-medium text-[#040404] dark:text-[#f9f8f9]"
            >
              {lang === 'id' ? 'Hapus Cache Saja' : 'Clear Temp Cache'}
            </button>

            {!confirmClearVault ? (
              <button
                type="button"
                onClick={() => setConfirmClearVault(true)}
                className="min-h-[40px] px-4 rounded-full border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-xs font-medium text-red-600 dark:text-red-400 inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {lang === 'id' ? 'Kosongkan Brankas' : 'Clear All Storage'}
              </button>
            ) : (
              <button
                type="button"
                onClick={async () => {
                  await clearAllVaultData();
                  setConfirmClearVault(false);
                  await onVaultCleared();
                  refreshStats();
                  onToast(lang === 'id' ? 'Semua data lokal dihapus.' : 'All local storage cleared.');
                }}
                className="min-h-[40px] px-4 rounded-full bg-red-600 text-white text-xs font-medium"
              >
                {lang === 'id' ? 'Konfirmasi Hapus Semua' : 'Confirm Erase All'}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* CARD 4: Rekomendasi, Bantuan, Kritik & Saran */}
      <section className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9]">
            {UI_TEXT.account.supportCard[lang]}
          </h2>
          <button
            type="button"
            onClick={onOpenLanding}
            className="min-h-[34px] px-3.5 rounded-full border border-zinc-200 dark:border-[#1d1d1d] text-xs font-medium text-[#040404] dark:text-[#f9f8f9] inline-flex items-center gap-1"
          >
            {lang === 'id' ? 'Halaman Produk' : 'Product Page'}
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText('OpenScan — 100% Offline Lightweight Scanner & PDF Toolkit (MIT)');
              onToast(lang === 'id' ? 'Teks rekomendasi disalin!' : 'Recommendation link copied!');
            }}
            className="min-h-[44px] rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-3 text-xs font-medium inline-flex items-center justify-center gap-2"
          >
            <Share2 className="w-4 h-4" />
            {lang === 'id' ? 'Rekomendasi' : 'Recommend App'}
          </button>

          <button
            type="button"
            onClick={() => setShowFaq((v) => !v)}
            className="min-h-[44px] rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-3 text-xs font-medium inline-flex items-center justify-center gap-2"
          >
            <HelpCircle className="w-4 h-4" />
            {lang === 'id' ? 'Bantuan' : 'Help & FAQ'}
          </button>
        </div>

        {showFaq && (
          <div className="bg-zinc-50 dark:bg-[#000000] border border-zinc-200 dark:border-[#1d1d1d] p-3.5 text-xs text-zinc-600 dark:text-[#d6d6d5] space-y-1.5">
            <p className="font-medium text-[#040404] dark:text-[#f9f8f9]">
              {lang === 'id' ? 'Panduan Offline & HP Spek Rendah' : 'Offline & Low-End Device Tips'}
            </p>
            <p>· {lang === 'id' ? 'Aktifkan Ukur Rata & Kisi di kamera untuk hasil lurus sempurna.' : 'Enable Ukur Rata & Kisi in the camera HUD for perfectly straight scans.'}</p>
            <p>· {lang === 'id' ? 'File yang dihapus masuk ke tab Sampah dan bisa dipulihkan.' : 'Deleted files move safely to the Trash tab where you can restore them.'}</p>
            <p>· {lang === 'id' ? 'Gunakan kualitas Eco untuk HP RAM 2–3 GB.' : 'Use Eco scan quality for 2–3 GB RAM phones.'}</p>
          </div>
        )}

        <div className="space-y-2.5 border-t border-zinc-200 dark:border-[#1d1d1d] pt-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium inline-flex items-center gap-1.5">
              <MessageSquarePlus className="w-4 h-4" />
              {lang === 'id' ? 'Kritik & Saran' : 'Feedback & Suggestions'}
            </span>
            <select
              value={feedbackCat}
              onChange={(e) => setFeedbackCat(e.target.value as 'rekomendasi' | 'kritik' | 'bug')}
              className="border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-2.5 py-1 text-[11px]"
            >
              <option value="kritik">{lang === 'id' ? 'Kritik & Saran' : 'Suggestion'}</option>
              <option value="bug">Bug Report</option>
              <option value="rekomendasi">Feature Request</option>
            </select>
          </div>
          <textarea
            value={feedbackText}
            onChange={(e) => setFeedbackText(e.target.value)}
            rows={2}
            placeholder={
              lang === 'id'
                ? 'Tulis kritik, saran fitur, atau laporan bug...'
                : 'Write feedback, feature ideas, or bug notes...'
            }
            className="w-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] p-3 text-xs text-[#040404] dark:text-[#f9f8f9]"
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={async () => {
                if (!feedbackText.trim()) return;
                await onUpdateAccount({
                  ...account,
                  feedbackLog: [
                    { id: `fb-${Date.now()}`, category: feedbackCat, message: feedbackText.trim(), createdAt: Date.now() },
                    ...account.feedbackLog,
                  ],
                });
                setFeedbackText('');
                onToast(lang === 'id' ? 'Kritik & saran tersimpan!' : 'Feedback saved locally!');
              }}
              className="min-h-[40px] px-5 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium"
            >
              {lang === 'id' ? 'Kirim Masukan' : 'Save Feedback'}
            </button>
            <button
              type="button"
              onClick={() => {
                const md = `### [${feedbackCat.toUpperCase()}] OpenScan\n- Flavor: ${settings.buildFlavor}\n- Notes: ${feedbackText || '(empty)'}`;
                navigator.clipboard?.writeText(md);
                onToast(lang === 'id' ? 'Markdown GitHub Issue disalin!' : 'GitHub Issue Markdown copied!');
              }}
              className="min-h-[40px] px-4 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Copy className="w-3.5 h-3.5" />
              GitHub Issue MD
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
