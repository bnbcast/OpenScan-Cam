import React, { useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Compass,
  Crop,
  FileText,
  Folder,
  Grid3x3,
  Layers,
  Lock,
  Menu,
  Minus,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type { Language, ScanModeId, TabId, ToolId } from '../types/app';

interface LandingPageProps {
  language: Language;
  onEnterApp: (targetTab?: TabId, openScanMode?: ScanModeId, openToolId?: ToolId) => void;
  onToggleLanguage: () => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({
  language,
  onEnterApp,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Hero interactive browser preview state
  const [heroPageMode, setHeroPageMode] = useState<'single' | 'multi'>('multi');
  const [heroGridOn, setHeroGridOn] = useState(true);
  const [heroActivePage, setHeroActivePage] = useState(1);

  // Feature row 1 interactive HUD mockup state
  const [featTilt, setFeatTilt] = useState(0);
  const [featKisi, setFeatKisi] = useState(true);
  const [featOrientation, setFeatOrientation] = useState<'auto' | 'horizontal' | 'vertical'>('auto');

  // Feature row 2 interactive PDF / Convert mockup state
  const [featToolTab, setFeatToolTab] = useState<'pdf' | 'sign' | 'export'>('pdf');

  // Feature row 3 interactive Vault / Trash mockup state
  const [featVaultTab, setFeatVaultTab] = useState<'vault' | 'trash'>('vault');
  const [featVaultLang, setFeatVaultLang] = useState<'EN' | 'ID'>('EN');

  // FAQ expandable state (readers can open one or several independently)
  const [openFaqs, setOpenFaqs] = useState<number[]>([0]);

  const toggleFaq = (idx: number) => {
    setOpenFaqs((prev) =>
      prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx]
    );
  };

  const navLinks = [
    { href: '#features', label: 'Features' },
    { href: '#process', label: 'Process' },
    { href: '#pricing', label: 'Pricing' },
    { href: '#faq', label: 'FAQ' },
  ];

  const isLevel = Math.abs(featTilt) <= 1.5;

  const faqs = [
    {
      q: 'Does OpenScan run 100% offline without uploading documents?',
      a: 'Yes. Every camera capture, 4-corner perspective warp, PDF merge/split, text-line detection, math solver, and file export executes locally in browser or Android WebView memory and writes strictly to local IndexedDB.',
    },
    {
      q: 'How does it stay fast on 2 GB and 3 GB RAM phones?',
      a: 'Eco scan mode caps the longest image edge at 1280px (Balanced 1800px, HD 2048px), generates 300px-wide thumbnails for list views instead of decoding full-res pages, and caps vertical long-image stitching at 7600px so low-end devices never hit memory crashes.',
    },
    {
      q: 'What is included in single-page and multi-page scanning?',
      a: 'Switch between One Page for instant single-sheet captures or Multi-Page to batch consecutive pages in a live bottom thumbnail tray before exporting them together as one A4, F4, or Letter PDF.',
    },
    {
      q: 'How do Kisi, Suara, and Ukur Rata improve scan alignment?',
      a: 'Kisi overlays a crisp 3x3 alignment grid, Suara plays a zero-asset synthesized shutter click, and Ukur Rata reads live gyroscope tilt to signal when your camera is flat at 0.0 degrees.',
    },
    {
      q: 'Are deleted documents lost immediately?',
      a: 'No. Deleting a file moves it into the local Recycle Bin inside IndexedDB, where you can restore it to its original folder or permanently clear it at any time.',
    },
    {
      q: 'Can I build the Android APK myself from source?',
      a: 'The web app builds from source with npm run build. Android APK packaging via Capacitor is documented in the README (one-time toolchain setup), and the GitHub Actions workflow typechecks, tests, and builds the web app on every push.',
    },
  ];

  const heroPages = [
    { num: 1, title: 'ID_Card_2in1.pdf', meta: 'A4 · 184 KB' },
    { num: 2, title: 'Contract_Page_02.jpg', meta: 'Auto · 212 KB' },
    { num: 3, title: 'Lecture_Notes.pdf', meta: 'F4 · 160 KB' },
  ];

  return (
    <div id="top" className="min-h-screen bg-[#000000] text-[#f9f8f9] selection:bg-[#a3cfff] selection:text-[#040404]">
      {/* 1. SITE HEADER — Strict 3-zone contract */}
      <header className="sticky top-0 z-40 border-b border-[#1d1d1d] bg-[#000000]/95 backdrop-blur-md">
        <div className="max-w-[1376px] mx-auto px-6 h-[72px] flex items-center justify-between gap-8">
          <a
            href="#top"
            className="text-[20px] font-medium tracking-[-0.02em] text-[#f9f8f9] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#a3cfff] focus-visible:outline-offset-4"
          >
            OpenScan
          </a>

          <nav className="hidden md:flex items-center gap-8 text-[15px] text-[#d6d6d5]" aria-label="Primary">
            {navLinks.map((link) => (
              <a
                key={link.href}
                href={link.href}
                className="hover:text-[#f9f8f9] transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#a3cfff] focus-visible:outline-offset-4"
              >
                {link.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onEnterApp('home')}
              className="rounded-full bg-[#ededed] hover:bg-white text-[#040404] px-5 py-2.5 text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 min-h-[40px] cursor-pointer focus-visible:outline-2 focus-visible:outline-[#a3cfff] focus-visible:outline-offset-2"
            >
              Open Studio
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="md:hidden min-h-[44px] min-w-[44px] rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-[#f9f8f9] flex items-center justify-center"
              aria-label="Toggle Menu"
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer Navigation */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-[#1d1d1d] bg-[#0b0b0b] px-6 py-5 space-y-4">
            <div className="flex flex-col space-y-1">
              {navLinks.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="py-3 border-b border-[#1d1d1d] text-base text-[#e5e5e4] hover:text-[#f9f8f9]"
                >
                  {link.label}
                </a>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                onEnterApp('home');
              }}
              className="w-full min-h-[44px] rounded-full bg-[#ededed] text-[#040404] text-sm font-medium"
            >
              Open Studio ({language.toUpperCase()})
            </button>
          </div>
        )}
      </header>

      {/* 2. HERO — Text & two actions beside browser-framed screenshot + key numbers */}
      <section className="max-w-[1376px] mx-auto px-6 pt-[85px] pb-[64px] lg:pt-[128px] lg:pb-[85px]">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-between space-y-10">
            <div className="space-y-6">
              <p className="text-sm text-[#d6d6d5] tracking-normal">
                100% offline · Zero telemetry · MIT open source
              </p>

              <h1 className="text-[48px] lg:text-[64px] font-medium leading-[1.04] tracking-[-0.025em] text-[#f9f8f9]">
                Offline document scanner built for speed.
              </h1>

              <p className="text-base leading-[1.65] text-[#e5e5e4] max-w-[54ch]">
                Capture single or multi-page PDFs, warp 4 corners, crop IDs, add searchable text notes, and annotate paperwork right inside your local vault. Engineered for 2 GB RAM Android devices with zero cloud lock-in.
              </p>

              <div className="flex flex-wrap items-center gap-4 pt-2">
                <button
                  type="button"
                  onClick={() => onEnterApp('home', 'document')}
                  className="min-h-[48px] px-7 py-3 rounded-full bg-[#ededed] hover:bg-white text-[#040404] text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#a3cfff] focus-visible:outline-offset-2"
                >
                  Launch Scanner
                </button>
                <button
                  type="button"
                  onClick={() => onEnterApp('tools')}
                  className="min-h-[48px] px-7 py-3 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] hover:border-[#3a3a3a] text-[#f9f8f9] text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#a3cfff] focus-visible:outline-offset-2"
                >
                  Explore 31 Tools
                </button>
              </div>
            </div>

            <div className="border-t border-[#1d1d1d] pt-8 grid grid-cols-3 gap-6">
              <div>
                <p className="text-3xl lg:text-4xl font-medium tracking-tight text-[#f9f8f9] tabular-nums">
                  31
                </p>
                <p className="mt-1 text-sm text-[#d6d6d5]">Offline tools</p>
              </div>
              <div>
                <p className="text-3xl lg:text-4xl font-medium tracking-tight text-[#f9f8f9] tabular-nums">
                  0 KB
                </p>
                <p className="mt-1 text-sm text-[#d6d6d5]">Telemetry sent</p>
              </div>
              <div>
                <p className="text-3xl lg:text-4xl font-medium tracking-tight text-[#f9f8f9] tabular-nums">
                  ~2 MB
                </p>
                <p className="mt-1 text-sm text-[#d6d6d5]">Offline precache</p>
              </div>
            </div>
          </div>

          {/* Browser-Framed Interactive Screenshot */}
          <div className="lg:col-span-6">
            <div className="h-full border border-[#1d1d1d] bg-[#0b0b0b] flex flex-col">
              {/* Browser Frame Bar */}
              <div className="border-b border-[#1d1d1d] px-4 py-3 flex items-center justify-between gap-4 bg-[#000000]">
                <div className="flex items-center gap-2 shrink-0" aria-hidden="true">
                  <span className="h-2.5 w-2.5 border border-[#2d2d2d] bg-[#161616]" />
                  <span className="h-2.5 w-2.5 border border-[#2d2d2d] bg-[#161616]" />
                  <span className="h-2.5 w-2.5 border border-[#2d2d2d] bg-[#161616]" />
                </div>
                <span className="text-xs font-mono text-[#d6d6d5] truncate">
                  openscan.local/studio
                </span>
                <span className="inline-flex items-center gap-1.5 text-xs font-mono text-[#a3cfff] whitespace-nowrap shrink-0">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#a3cfff]" aria-hidden="true" />
                  Offline Ready
                </span>
              </div>

              {/* Neutral Monochrome Studio Viewport */}
              <div className="flex-1 p-5 flex flex-col justify-between gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1d1d1d] pb-3">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setHeroPageMode('single')}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors whitespace-nowrap ${
                        heroPageMode === 'single'
                          ? 'bg-[#ededed] text-[#040404]'
                          : 'border border-[#1d1d1d] text-[#d6d6d5] hover:text-[#f9f8f9]'
                      }`}
                    >
                      1 Page
                    </button>
                    <button
                      type="button"
                      onClick={() => setHeroPageMode('multi')}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors whitespace-nowrap ${
                        heroPageMode === 'multi'
                          ? 'bg-[#ededed] text-[#040404]'
                          : 'border border-[#1d1d1d] text-[#d6d6d5] hover:text-[#f9f8f9]'
                      }`}
                    >
                      Multi-Page
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setHeroGridOn((g) => !g)}
                    className={`px-3 py-1.5 rounded-full text-xs font-mono border transition-colors whitespace-nowrap ${
                      heroGridOn
                        ? 'border-[#333333] bg-[#141414] text-[#f9f8f9]'
                        : 'border-[#1d1d1d] text-[#d6d6d5]'
                    }`}
                  >
                    Kisi: {heroGridOn ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Neutral Document Scan Canvas */}
                <div className="relative border border-[#1d1d1d] bg-[#000000] min-h-[260px] flex items-center justify-center p-6">
                  {heroGridOn && (
                    <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                      {Array.from({ length: 9 }).map((_, idx) => (
                        <div key={idx} className="border border-[#1d1d1d]/80" />
                      ))}
                    </div>
                  )}

                  {/* Scanned monochrome sheet inside 4-corner frame */}
                  <div className="relative z-10 w-full max-w-[300px] border border-[#383838] bg-[#e5e5e4] text-[#040404] p-5 space-y-3">
                    <div className="flex items-center justify-between border-b border-[#040404]/15 pb-2">
                      <span className="text-[11px] font-mono uppercase tracking-wider">
                        {heroPages[heroActivePage - 1]?.title}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums">
                        0{heroActivePage}
                      </span>
                    </div>
                    <div className="space-y-2 pt-1">
                      <div className="h-2.5 w-3/4 bg-[#040404]/80" />
                      <div className="h-2 w-full bg-[#040404]/30" />
                      <div className="h-2 w-5/6 bg-[#040404]/30" />
                      <div className="h-2 w-2/3 bg-[#040404]/25" />
                    </div>
                    <div className="pt-3 border-t border-[#040404]/15 flex items-center justify-between text-[11px] font-mono">
                      <span>{heroPages[heroActivePage - 1]?.meta}</span>
                      <span>HD 2048px</span>
                    </div>
                    {/* Sharp 4-corner markers */}
                    <span className="absolute -top-1.5 -left-1.5 h-3 w-3 bg-[#ededed] border border-[#040404]" />
                    <span className="absolute -top-1.5 -right-1.5 h-3 w-3 bg-[#ededed] border border-[#040404]" />
                    <span className="absolute -bottom-1.5 -right-1.5 h-3 w-3 bg-[#ededed] border border-[#040404]" />
                    <span className="absolute -bottom-1.5 -left-1.5 h-3 w-3 bg-[#ededed] border border-[#040404]" />
                  </div>

                  {/* Horizon Status Overlay */}
                  <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between text-[11px] font-mono">
                    <span className="text-[#a3cfff]">Level 0.0° · Ready</span>
                    <span className="text-[#d6d6d5]">Auto Orientation</span>
                  </div>
                </div>

                {/* Bottom Multi-Page Batch Tray */}
                <div className="border-t border-[#1d1d1d] pt-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 overflow-x-auto">
                    {(heroPageMode === 'single' ? heroPages.slice(0, 1) : heroPages).map((pg) => (
                      <button
                        key={pg.num}
                        type="button"
                        onClick={() => setHeroActivePage(pg.num)}
                        className={`px-3 py-1.5 border text-left transition-colors whitespace-nowrap shrink-0 ${
                          heroActivePage === pg.num
                            ? 'border-[#ededed] bg-[#141414] text-[#f9f8f9]'
                            : 'border-[#1d1d1d] bg-[#000000] text-[#d6d6d5]'
                        }`}
                      >
                        <span className="text-[11px] font-mono block tabular-nums">
                          Page 0{pg.num}
                        </span>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => onEnterApp('home', 'document')}
                    className="rounded-full bg-[#ededed] text-[#040404] px-4 py-1.5 text-xs font-medium whitespace-nowrap shrink-0"
                  >
                    Try Live
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 3. LOGO CLOUD — 6 monochrome marks under a caption */}
      <section className="border-t border-[#1d1d1d] py-[64px] lg:py-[85px]">
        <div className="max-w-[1376px] mx-auto px-6 space-y-8">
          <p className="text-sm text-[#d6d6d5]">
            Built on audited MIT packages and offline browser standards
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border border-[#1d1d1d] divide-y sm:divide-y-0 sm:divide-x divide-[#1d1d1d]">
            {[
              { name: 'PDF-Lib MIT', glyph: 'M4 4h16v16H4z M8 9h8 M8 13h5' },
              { name: 'IndexedDB', glyph: 'M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3v10c0 1.7-3.6 3-8 3s-8-1.3-8-3V7z' },
              { name: 'PWA Offline', glyph: 'M5 12h14 M12 5l7 7-7 7' },
              { name: 'MathJS', glyph: 'M5 17L19 7 M6 7h4 M14 17h4' },
              { name: 'jsQR Engine', glyph: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M15 15h5v5h-5z' },
              { name: 'GitHub Releases', glyph: 'M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z' },
            ].map((item) => (
              <div
                key={item.name}
                className="h-20 px-5 flex items-center gap-3 bg-[#0b0b0b]"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="w-5 h-5 text-[#e5e5e4] shrink-0"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  aria-hidden="true"
                >
                  <path d={item.glyph} />
                </svg>
                <span className="text-sm font-medium text-[#e5e5e4] whitespace-nowrap">
                  {item.name}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 4. FEATURES — 3 alternating text & framed interactive UI mockup rows */}
      <section id="features" className="border-t border-[#1d1d1d] pt-[85px] pb-[64px] lg:pt-[128px] lg:pb-[85px]">
        <div className="max-w-[1376px] mx-auto px-6 space-y-[85px] lg:space-y-[128px]">
          <div className="max-w-2xl space-y-4">
            <p className="text-sm text-[#d6d6d5]">Capabilities</p>
            <h2 className="text-3xl lg:text-5xl font-medium tracking-[-0.02em] leading-[1.1] text-[#f9f8f9]">
              Every scan and PDF utility on one local surface.
            </h2>
          </div>

          {/* Row 1: Text Left / Framed Mockup Right */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-5 space-y-5">
              <span className="text-sm font-mono text-[#d6d6d5]">01</span>
              <h3 className="text-2xl lg:text-3xl font-medium tracking-[-0.015em] text-[#f9f8f9]">
                Camera HUD with Kisi, Suara, Ukur Rata, and 4-corner crop
              </h3>
              <p className="text-base leading-[1.65] text-[#e5e5e4]">
                Switch seamlessly between one-page speed and multi-page batching. Auto, horizontal, and vertical orientations pair with a live tilt horizon bar and draggable 4-corner perspective warp.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => onEnterApp('home', 'document')}
                  className="min-h-[44px] px-6 py-2.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] hover:border-[#3a3a3a] text-sm font-medium text-[#f9f8f9]"
                >
                  Open Camera Studio
                </button>
              </div>
            </div>

            <div className="lg:col-span-7 border border-[#1d1d1d] bg-[#0b0b0b] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1d1d1d] pb-4">
                <div className="flex items-center gap-2">
                  {(['auto', 'horizontal', 'vertical'] as const).map((ori) => (
                    <button
                      key={ori}
                      type="button"
                      onClick={() => setFeatOrientation(ori)}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-medium capitalize ${
                        featOrientation === ori
                          ? 'bg-[#ededed] text-[#040404]'
                          : 'border border-[#1d1d1d] text-[#d6d6d5]'
                      }`}
                    >
                      {ori}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setFeatKisi((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-[#1d1d1d] text-xs font-mono text-[#f9f8f9]"
                >
                  <Grid3x3 className="w-3.5 h-3.5" />
                  Kisi {featKisi ? 'On' : 'Off'}
                </button>
              </div>

              <div className="relative border border-[#1d1d1d] bg-[#000000] h-56 flex flex-col items-center justify-center p-4 overflow-hidden">
                {featKisi && (
                  <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                    {Array.from({ length: 9 }).map((_, idx) => (
                      <div key={idx} className="border border-[#1d1d1d]" />
                    ))}
                  </div>
                )}

                <div
                  style={{ transform: `rotate(${featTilt}deg)` }}
                  className="relative z-10 w-44 h-0.5 bg-[#f9f8f9] transition-transform duration-100"
                />
                <div className="relative z-10 mt-4 flex items-center gap-2 text-xs font-mono">
                  <Compass className="w-3.5 h-3.5 text-[#a3cfff]" />
                  <span className={isLevel ? 'text-[#a3cfff]' : 'text-[#ef4444]'}>
                    {featTilt > 0 ? `+${featTilt}` : featTilt}° · {isLevel ? 'LEVEL READY' : 'ADJUST TILT'}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-4 text-xs font-mono text-[#d6d6d5]">
                <label htmlFor="landing-tilt-slider" className="whitespace-nowrap">
                  Simulate Ukur Rata
                </label>
                <input
                  id="landing-tilt-slider"
                  type="range"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={featTilt}
                  onChange={(e) => setFeatTilt(Number(e.target.value))}
                  className="flex-1 accent-[#a3cfff]"
                />
                <span className="w-12 text-right tabular-nums">{featTilt}°</span>
              </div>
            </div>
          </div>

          {/* Row 2: Framed Mockup Left / Text Right */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-7 order-2 lg:order-1 border border-[#1d1d1d] bg-[#0b0b0b] p-6 space-y-5">
              <div className="flex flex-wrap items-center gap-2 border-b border-[#1d1d1d] pb-4">
                {(
                  [
                    ['pdf', 'Merge & Split'],
                    ['sign', 'Sign & Annotate'],
                    ['export', 'Word / Excel / PPT'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setFeatToolTab(id)}
                    className={`px-4 py-1.5 rounded-full text-xs font-medium whitespace-nowrap ${
                      featToolTab === id
                        ? 'bg-[#ededed] text-[#040404]'
                        : 'border border-[#1d1d1d] text-[#d6d6d5]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="border border-[#1d1d1d] bg-[#000000] p-5 space-y-4">
                {featToolTab === 'pdf' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-xs font-mono text-[#d6d6d5]">
                      <span>PDF-Lib Pipeline (MIT)</span>
                      <span className="text-[#a3cfff]">Status: Offline Ready</span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {['Page 01 · A4', 'Page 02 · F4', 'Page 03 · Letter'].map((p) => (
                        <div key={p} className="border border-[#1d1d1d] bg-[#0b0b0b] p-3">
                          <FileText className="w-4 h-4 text-[#e5e5e4] mb-2" />
                          <p className="text-xs font-mono text-[#f9f8f9]">{p}</p>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center justify-between border-t border-[#1d1d1d] pt-3 text-xs text-[#e5e5e4]">
                      <span>Merged output: 3 pages · Eco compression</span>
                      <span className="font-mono tabular-nums">148 KB</span>
                    </div>
                  </div>
                )}

                {featToolTab === 'sign' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-xs font-mono text-[#d6d6d5]">
                      <span>Annotations & Transparent Signature</span>
                      <span className="text-[#a3cfff]">Status: Flattened</span>
                    </div>
                    <div className="border border-[#1d1d1d] bg-[#0b0b0b] p-4 space-y-2">
                      <p className="text-sm text-[#f9f8f9]">Highlighter · Ink Pen · Sticky Note Callouts</p>
                      <p className="text-xs text-[#d6d6d5]">
                        Stamp reusable transparent signatures or diagonal watermarks without sending files to a server.
                      </p>
                    </div>
                  </div>
                )}

                {featToolTab === 'export' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-xs font-mono text-[#d6d6d5]">
                      <span>Document Converters</span>
                      <span className="text-[#a3cfff]">Status: Local Export</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
                      {['Word (.rtf)', 'Excel (.csv)', 'Slides (.html)', 'Long Image'].map((fmt) => (
                        <div key={fmt} className="border border-[#1d1d1d] bg-[#0b0b0b] p-3 text-[#f9f8f9]">
                          {fmt}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-5 order-1 lg:order-2 space-y-5">
              <span className="text-sm font-mono text-[#d6d6d5]">02</span>
              <h3 className="text-2xl lg:text-3xl font-medium tracking-[-0.015em] text-[#f9f8f9]">
                Merge, split, lock, annotate, and convert offline
              </h3>
              <p className="text-base leading-[1.65] text-[#e5e5e4]">
                Powered by MIT-licensed pdf-lib, jsqr, and mathjs. Combine scans, reorder or split pages, apply transparent signatures, heal smudges with Smart Delete, and export Word, Excel, or long stitched images locally.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => onEnterApp('tools')}
                  className="min-h-[44px] px-6 py-2.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] hover:border-[#3a3a3a] text-sm font-medium text-[#f9f8f9]"
                >
                  Browse All 31 Tools
                </button>
              </div>
            </div>
          </div>

          {/* Row 3: Text Left / Framed Mockup Right */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-5 space-y-5">
              <span className="text-sm font-mono text-[#d6d6d5]">03</span>
              <h3 className="text-2xl lg:text-3xl font-medium tracking-[-0.015em] text-[#f9f8f9]">
                IndexedDB vault, bilingual UI, and safe Trash restore
              </h3>
              <p className="text-base leading-[1.65] text-[#e5e5e4]">
                Organize documents in folders, gate the app with a PIN lock, and search your documents by title and the text you add to them. Deleted files rest safely in the Recycle Bin until you restore or empty them.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => onEnterApp('files')}
                  className="min-h-[44px] px-6 py-2.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] hover:border-[#3a3a3a] text-sm font-medium text-[#f9f8f9]"
                >
                  Inspect File Vault
                </button>
              </div>
            </div>

            <div className="lg:col-span-7 border border-[#1d1d1d] bg-[#0b0b0b] p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1d1d1d] pb-4">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setFeatVaultTab('vault')}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-medium ${
                      featVaultTab === 'vault'
                        ? 'bg-[#ededed] text-[#040404]'
                        : 'border border-[#1d1d1d] text-[#d6d6d5]'
                    }`}
                  >
                    {featVaultLang === 'ID' ? 'Brankas (3)' : 'Vault (3)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFeatVaultTab('trash')}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-medium ${
                      featVaultTab === 'trash'
                        ? 'bg-[#ededed] text-[#040404]'
                        : 'border border-[#1d1d1d] text-[#d6d6d5]'
                    }`}
                  >
                    {featVaultLang === 'ID' ? 'Sampah (1)' : 'Trash (1)'}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setFeatVaultLang((l) => (l === 'EN' ? 'ID' : 'EN'))}
                  className="px-3 py-1.5 rounded-full border border-[#1d1d1d] text-xs font-mono text-[#f9f8f9]"
                >
                  Lang: {featVaultLang}
                </button>
              </div>

              <div className="divide-y divide-[#1d1d1d] border border-[#1d1d1d] bg-[#000000]">
                {featVaultTab === 'vault' ? (
                  [
                    {
                      title: featVaultLang === 'ID' ? 'KTP_Ahmad_Fauzi_2in1' : 'ID_Card_2in1_A4',
                      meta: 'ID Card · 1 pg · 142 KB',
                      locked: true,
                    },
                    {
                      title: featVaultLang === 'ID' ? 'Catatan_Kuliah_F4' : 'Calculus_Whiteboard_Notes',
                      meta: 'Whiteboard · 3 pg · 380 KB',
                      locked: false,
                    },
                    {
                      title: featVaultLang === 'ID' ? 'Kwitansi_Koperasi_2026' : 'Invoice_Archive_2026',
                      meta: 'Text Indexed · 1 pg · 96 KB',
                      locked: false,
                    },
                  ].map((row) => (
                    <div key={row.title} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <Folder className="w-4 h-4 text-[#d6d6d5] shrink-0" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#f9f8f9] truncate">{row.title}</p>
                          <p className="text-xs font-mono text-[#d6d6d5]">{row.meta}</p>
                        </div>
                      </div>
                      {row.locked ? (
                        <Lock className="w-4 h-4 text-[#a3cfff] shrink-0" />
                      ) : (
                        <span className="text-xs font-mono text-[#a3cfff]">Saved</span>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="px-4 py-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <Trash2 className="w-4 h-4 text-[#ef4444] shrink-0" />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#f9f8f9] truncate">
                          {featVaultLang === 'ID' ? 'Draft_Surat_Lama.pdf' : 'Old_Draft_Receipt.pdf'}
                        </p>
                        <p className="text-xs font-mono text-[#d6d6d5]">1 pg · 84 KB · Soft deleted</p>
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs font-mono text-[#a3cfff] shrink-0">
                      <RotateCcw className="w-3.5 h-3.5" />
                      {featVaultLang === 'ID' ? 'Pulihkan' : 'Restore'}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 5. PROCESS — 3 connected steps */}
      <section id="process" className="border-t border-[#1d1d1d] pt-[85px] pb-[64px] lg:pt-[128px] lg:pb-[85px]">
        <div className="max-w-[1376px] mx-auto px-6 space-y-12">
          <div className="max-w-2xl space-y-4">
            <p className="text-sm text-[#d6d6d5]">Workflow</p>
            <h2 className="text-3xl lg:text-5xl font-medium tracking-[-0.02em] leading-[1.1] text-[#f9f8f9]">
              Three steps from camera frame to signed PDF.
            </h2>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-0 border border-[#1d1d1d] divide-y lg:divide-y-0 lg:divide-x divide-[#1d1d1d]">
            {[
              {
                num: '01',
                title: 'Align and capture',
                body: 'Enable Kisi, Suara, and Ukur Rata in single-page or multi-page mode. Capture from camera, gallery, or test sample.',
                icon: Layers,
              },
              {
                num: '02',
                title: 'Warp corners and clean',
                body: 'Drag the four perspective handles, apply Whiteboard or Magic filters, and highlight, sign, or remove faint stamps locally.',
                icon: Crop,
              },
              {
                num: '03',
                title: 'Organize and export',
                body: 'Index into IndexedDB folders with optional PIN lock, then output A4, F4, or Letter PDFs, Word RTF, CSV, or printed sheets.',
                icon: FileText,
              },
            ].map((step, idx) => {
              const Icon = step.icon;
              return (
                <div key={step.num} className="bg-[#0b0b0b] p-8 flex flex-col justify-between gap-8 relative">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-sm font-mono text-[#a3cfff] tabular-nums">{step.num}</span>
                    <div className="hidden lg:block flex-1 h-[1px] bg-[#1d1d1d]" aria-hidden="true" />
                    <Icon className="w-5 h-5 text-[#e5e5e4] shrink-0" />
                  </div>
                  <div className="space-y-3">
                    <h3 className="text-xl font-medium text-[#f9f8f9]">{step.title}</h3>
                    <p className="text-base leading-[1.6] text-[#d6d6d5]">{step.body}</p>
                  </div>
                  <span className="text-xs font-mono text-[#d6d6d5]">
                    {idx === 0 ? 'Camera / Gallery' : idx === 1 ? 'Canvas Engine' : 'IndexedDB Vault'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 6. ARCHITECTURE & GUARANTEES — Honest on-device engineering specs */}
      <section className="border-t border-[#1d1d1d] pt-[85px] pb-[64px] lg:pt-[128px] lg:pb-[85px]">
        <div className="max-w-[1376px] mx-auto px-6 space-y-8">
          <div className="max-w-2xl space-y-3">
            <p className="text-sm text-[#d6d6d5]">Architecture</p>
            <h2 className="text-3xl lg:text-4xl font-medium tracking-[-0.02em] text-[#f9f8f9]">
              Zero cloud servers. Built for real device limits.
            </h2>
          </div>

          {/* Core Commitment */}
          <div className="border border-[#1d1d1d] bg-[#0b0b0b] p-8 lg:p-12 space-y-8">
            <p className="text-2xl lg:text-[32px] font-medium leading-[1.25] tracking-[-0.015em] text-[#f9f8f9] max-w-4xl">
              Every perspective warp, adaptive Sauvola ink threshold, PDF merge, and on-device text indexing executes directly inside your device memory—with zero telemetry, zero watermarks, and zero mandatory accounts.
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-6 border-t border-[#1d1d1d] pt-6">
              <div>
                <p className="text-xl font-mono font-medium text-[#a3cfff] tabular-nums">100%</p>
                <p className="text-xs text-[#d6d6d5] mt-1">Local browser &amp; WebView</p>
              </div>
              <div>
                <p className="text-xl font-mono font-medium text-[#f9f8f9] tabular-nums">1280 px</p>
                <p className="text-xs text-[#d6d6d5] mt-1">Eco longest-edge cap</p>
              </div>
              <div>
                <p className="text-xl font-mono font-medium text-[#f9f8f9] tabular-nums">7,600 px</p>
                <p className="text-xs text-[#d6d6d5] mt-1">Safe vertical stitch limit</p>
              </div>
              <div>
                <p className="text-xl font-mono font-medium text-[#f9f8f9] tabular-nums">MIT</p>
                <p className="text-xs text-[#d6d6d5] mt-1">Auditable open source</p>
              </div>
            </div>
          </div>

          {/* 2 Technical Breakdown Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="border border-[#1d1d1d] bg-[#0b0b0b] p-8 flex flex-col justify-between gap-6">
              <div className="space-y-2.5">
                <p className="text-xs font-mono text-[#a3cfff]">OFF-THREAD WORKER PIPELINE</p>
                <h3 className="text-lg font-medium text-[#f9f8f9]">
                  Responsive camera HUD on 2–3 GB RAM phones
                </h3>
                <p className="text-base leading-[1.65] text-[#d6d6d5]">
                  Projective homography warps, live blur/glare telemetry, and Sobel edge detection run in a background Web Worker while thumbnails are capped at 300 px so vault scrolling stays smooth.
                </p>
              </div>
              <div className="border-t border-[#1d1d1d] pt-4 text-xs font-mono text-[#d6d6d5]">
                Eco · Balanced · HD presets + built-in benchmark
              </div>
            </div>

            <div className="border border-[#1d1d1d] bg-[#0b0b0b] p-8 flex flex-col justify-between gap-6">
              <div className="space-y-2.5">
                <p className="text-xs font-mono text-[#a3cfff]">PORTABLE OPEN EXPORTS</p>
                <h3 className="text-lg font-medium text-[#f9f8f9]">
                  Standard formats with local Recycle Bin safety
                </h3>
                <p className="text-base leading-[1.65] text-[#d6d6d5]">
                  Save multi-page PDFs (A4, F4, Letter), RTF documents, CSV tables, HTML slide decks, or JPG/PNG sheets. Deleted scans rest safely in the local Trash bin until restored or cleared.
                </p>
              </div>
              <div className="border-t border-[#1d1d1d] pt-4 text-xs font-mono text-[#d6d6d5]">
                IndexedDB Vault · Folder filters · App PIN lock
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 7. PRICING — 3 plans side by side, recommended one marked */}
      <section id="pricing" className="border-t border-[#1d1d1d] pt-[85px] pb-[64px] lg:pt-[128px] lg:pb-[85px]">
        <div className="max-w-[1376px] mx-auto px-6 space-y-12">
          <div className="max-w-2xl space-y-4">
            <p className="text-sm text-[#d6d6d5]">Editions</p>
            <h2 className="text-3xl lg:text-5xl font-medium tracking-[-0.02em] leading-[1.1] text-[#f9f8f9]">
              Open source by default, ready for campus and self-hosted APK builds.
            </h2>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 border border-[#1d1d1d] divide-y lg:divide-y-0 lg:divide-x divide-[#1d1d1d]">
            {/* Plan 1 */}
            <div className="bg-[#0b0b0b] p-8 flex flex-col justify-between gap-8">
              <div className="space-y-6">
                <div className="space-y-2">
                  <p className="text-sm text-[#d6d6d5]">Community FOSS</p>
                  <p className="text-4xl font-medium text-[#f9f8f9] tabular-nums">$0</p>
                  <p className="text-sm text-[#d6d6d5]">MIT license · PWA & local vault</p>
                </div>
                <ul className="space-y-3 border-t border-[#1d1d1d] pt-6 text-sm text-[#e5e5e4]">
                  {[
                    'All 31 offline scan & PDF tools',
                    'Single & multi-page batch tray',
                    '4-corner perspective warp & annotations',
                    'Local IndexedDB vault with Recycle Bin',
                  ].map((f) => (
                    <li key={f} className="flex items-start gap-2.5">
                      <Check className="w-4 h-4 text-[#d6d6d5] shrink-0 mt-0.5" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <button
                type="button"
                onClick={() => onEnterApp('home')}
                className="w-full min-h-[44px] rounded-full border border-[#1d1d1d] bg-[#000000] hover:border-[#3a3a3a] text-sm font-medium text-[#f9f8f9]"
              >
                Open Web Studio
              </button>
            </div>

            {/* Plan 2 — Recommended */}
            <div className="bg-[#121212] p-8 flex flex-col justify-between gap-8">
              <div className="space-y-6">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm text-[#f9f8f9]">Education Plan</p>
                    <span className="text-xs font-mono text-[#a3cfff]">Recommended</span>
                  </div>
                  <p className="text-4xl font-medium text-[#f9f8f9] tabular-nums">$0</p>
                  <p className="text-sm text-[#d6d6d5]">Verified .ac.id · .sch.id · .edu email</p>
                </div>
                <ul className="space-y-3 border-t border-[#1d1d1d] pt-6 text-sm text-[#f9f8f9]">
                  {[
                    'Instant +100 Saldo offline bonus',
                    'F4 / Folio & A4 Indonesian campus presets',
                    'Pas Foto 2x3, 3x4, 4x6 print layout sheets',
                    'Formula solver & bilingual EN/ID UI',
                  ].map((f) => (
                    <li key={f} className="flex items-start gap-2.5">
                      <Check className="w-4 h-4 text-[#a3cfff] shrink-0 mt-0.5" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <button
                type="button"
                onClick={() => onEnterApp('account')}
                className="w-full min-h-[44px] rounded-full bg-[#ededed] hover:bg-white text-[#040404] text-sm font-medium"
              >
                Verify Campus Email
              </button>
            </div>

            {/* Plan 3 */}
            <div className="bg-[#0b0b0b] p-8 flex flex-col justify-between gap-8">
              <div className="space-y-6">
                <div className="space-y-2">
                  <p className="text-sm text-[#d6d6d5]">Self-Hosted APK</p>
                  <p className="text-4xl font-medium text-[#f9f8f9]">GitHub CI</p>
                  <p className="text-sm text-[#d6d6d5]">Reproducible Android releases</p>
                </div>
                <ul className="space-y-3 border-t border-[#1d1d1d] pt-6 text-sm text-[#e5e5e4]">
                  {[
                    'MIT-licensed — build it yourself from source',
                    'GitHub Actions CI: typecheck, tests, web build',
                    'App PIN lock for casual access',
                    'Local vault export (PDF/JPG), no cloud sync',
                  ].map((f) => (
                    <li key={f} className="flex items-start gap-2.5">
                      <Check className="w-4 h-4 text-[#d6d6d5] shrink-0 mt-0.5" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <button
                type="button"
                onClick={() => onEnterApp('account')}
                className="w-full min-h-[44px] rounded-full border border-[#1d1d1d] bg-[#000000] hover:border-[#3a3a3a] text-sm font-medium text-[#f9f8f9]"
              >
                Configure Flavor
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 8. FAQ — 6 expandable questions, independently toggleable */}
      <section id="faq" className="border-t border-[#1d1d1d] pt-[85px] pb-[64px] lg:pt-[128px] lg:pb-[85px]">
        <div className="max-w-[1376px] mx-auto px-6 grid grid-cols-1 lg:grid-cols-12 gap-12">
          <div className="lg:col-span-4 space-y-4">
            <p className="text-sm text-[#d6d6d5]">Questions</p>
            <h2 className="text-3xl lg:text-4xl font-medium tracking-[-0.02em] text-[#f9f8f9]">
              Answers for low-spec phones and FOSS builds.
            </h2>
          </div>

          <div className="lg:col-span-8 border-t border-[#1d1d1d]">
            {faqs.map((item, idx) => {
              const isOpen = openFaqs.includes(idx);
              return (
                <div key={item.q} className="border-b border-[#1d1d1d]">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleFaq(idx)}
                    className="w-full py-6 flex items-center justify-between gap-6 text-left min-h-[56px] cursor-pointer"
                  >
                    <span className="text-base lg:text-lg font-medium text-[#f9f8f9]">
                      {item.q}
                    </span>
                    {isOpen ? (
                      <Minus className="w-4 h-4 text-[#a3cfff] shrink-0" />
                    ) : (
                      <Plus className="w-4 h-4 text-[#d6d6d5] shrink-0" />
                    )}
                  </button>
                  {isOpen && (
                    <div className="pb-6 pr-8 text-base leading-[1.65] text-[#d6d6d5]">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 9. CLOSING — Inverted full-width banner (#efedef ground, #040404 ink) with 2 pill actions */}
      <section className="bg-[#efedef] text-[#040404] border-t border-[#1d1d1d] pt-[85px] pb-[64px] lg:pt-[128px] lg:pb-[85px]">
        <div className="max-w-[1376px] mx-auto px-6 flex flex-col lg:flex-row lg:items-end justify-between gap-10">
          <div className="space-y-4 max-w-2xl">
            <p className="text-sm text-[#040404]/75">Ready offline</p>
            <h2 className="text-4xl lg:text-[56px] font-medium leading-[1.06] tracking-[-0.025em] text-[#040404]">
              Start scanning directly on your device.
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-4 shrink-0">
            <button
              type="button"
              onClick={() => onEnterApp('home', 'document')}
              className="min-h-[48px] px-7 py-3 rounded-full bg-[#040404] hover:bg-[#1a1a1a] text-[#efedef] text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Launch Web Studio
            </button>
            <button
              type="button"
              onClick={() => onEnterApp('tools')}
              className="min-h-[48px] px-7 py-3 rounded-full border border-[#040404]/30 hover:border-[#040404] text-[#040404] text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Explore All Tools
              <ArrowUpRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </section>

      {/* 10. FOOTER — Company details, 3 link columns, social links, copyright & note */}
      <footer className="bg-[#000000] border-t border-[#1d1d1d] py-[64px]">
        <div className="max-w-[1376px] mx-auto px-6 space-y-12">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-10">
            <div className="md:col-span-5 space-y-4">
              <span className="text-[20px] font-medium tracking-[-0.02em] text-[#f9f8f9] block">
                OpenScan
              </span>
              <p className="text-sm leading-[1.6] text-[#d6d6d5] max-w-sm">
                OpenScan is an offline-first bilingual document scanner, PDF workbench, and local vault engineered for low-RAM Android hardware and PWA browsers.
              </p>
              <p className="inline-flex items-center gap-2 text-xs font-mono text-[#a3cfff]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#a3cfff]" aria-hidden="true" />
                Local IndexedDB Storage Active
              </p>
            </div>

            <div className="md:col-span-7 grid grid-cols-2 sm:grid-cols-3 gap-8 text-sm">
              <div className="space-y-3">
                <p className="font-medium text-[#f9f8f9]">Studio</p>
                <ul className="space-y-2.5 text-[#d6d6d5]">
                  <li>
                    <button type="button" onClick={() => onEnterApp('home')} className="hover:text-[#f9f8f9] text-left">
                      Scanner Studio
                    </button>
                  </li>
                  <li>
                    <button type="button" onClick={() => onEnterApp('files')} className="hover:text-[#f9f8f9] text-left">
                      Files &amp; Trash
                    </button>
                  </li>
                  <li>
                    <button type="button" onClick={() => onEnterApp('tools')} className="hover:text-[#f9f8f9] text-left">
                      31 Offline Tools
                    </button>
                  </li>
                  <li>
                    <button type="button" onClick={() => onEnterApp('account')} className="hover:text-[#f9f8f9] text-left">
                      Account &amp; PIN
                    </button>
                  </li>
                </ul>
              </div>

              <div className="space-y-3">
                <p className="font-medium text-[#f9f8f9]">Capabilities</p>
                <ul className="space-y-2.5 text-[#d6d6d5]">
                  <li>
                    <button type="button" onClick={() => onEnterApp('home', 'id_card')} className="hover:text-[#f9f8f9] text-left">
                      ID Card 2-in-1
                    </button>
                  </li>
                  <li>
                    <button type="button" onClick={() => onEnterApp('home', 'pas_foto')} className="hover:text-[#f9f8f9] text-left">
                      Pas Foto Studio
                    </button>
                  </li>
                  <li>
                    <button type="button" onClick={() => onEnterApp('tools', undefined, 'edit_merge')} className="hover:text-[#f9f8f9] text-left">
                      PDF Merge &amp; Split
                    </button>
                  </li>
                  <li>
                    <button type="button" onClick={() => onEnterApp('tools', undefined, 'util_qr')} className="hover:text-[#f9f8f9] text-left">
                      Offline QR &amp; CountCam
                    </button>
                  </li>
                </ul>
              </div>

              <div className="space-y-3">
                <p className="font-medium text-[#f9f8f9]">Open Source</p>
                <ul className="space-y-2.5 text-[#d6d6d5]">
                  <li>
                    <a href="#features" className="hover:text-[#f9f8f9]">
                      Capabilities
                    </a>
                  </li>
                  <li>
                    <a href="#process" className="hover:text-[#f9f8f9]">
                      Workflow
                    </a>
                  </li>
                  <li>
                    <a href="#pricing" className="hover:text-[#f9f8f9]">
                      Education Plan
                    </a>
                  </li>
                  <li>
                    <a href="#faq" className="hover:text-[#f9f8f9]">
                      FAQ
                    </a>
                  </li>
                </ul>
              </div>
            </div>
          </div>

          <div className="border-t border-[#1d1d1d] pt-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-[#d6d6d5]">
            <div className="space-y-1">
              <p>© 2026 OpenScan Contributors. MIT Open Source License.</p>
              <p className="text-[#d6d6d5]/80">
                Note: All document processing, text indexing, and storage run strictly offline on your device.
              </p>
            </div>
            <div className="flex items-center gap-6 shrink-0">
              <a
                href="https://github.com/bnbcast/OpenScan-Cam"
                target="_blank"
                rel="noreferrer"
                className="hover:text-[#f9f8f9] transition-colors"
              >
                GitHub
              </a>
              <a
                href="https://github.com/bnbcast/OpenScan-Cam/releases"
                target="_blank"
                rel="noreferrer"
                className="hover:text-[#f9f8f9] transition-colors"
              >
                Releases
              </a>
              <button
                type="button"
                onClick={() => onEnterApp('account')}
                className="hover:text-[#f9f8f9] transition-colors"
              >
                Feedback
              </button>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
};
