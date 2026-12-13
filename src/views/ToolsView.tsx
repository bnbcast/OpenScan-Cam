import React, { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  BookOpen,
  Calculator,
  Camera,
  Clock,
  CreditCard,
  Eraser,
  FileImage,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  GalleryVerticalEnd,
  Hash,
  Highlighter,
  ImagePlus,
  Languages,
  Lock,
  Merge,
  Minimize2,
  PenTool,
  Presentation,
  Printer,
  QrCode,
  ScanText,
  Scissors,
  Search,
  Sparkles,
  Stamp,
  Tv,
  UserSquare2,
  Wand2,
} from 'lucide-react';
import { TOOL_CATALOG, UI_TEXT } from '../i18n/translations';
import type { Language, ScanModeId, ToolId } from '../types/app';

const TOOL_ICONS: Record<ToolId, React.ElementType> = {
  scan_document: Camera,
  scan_id_card: CreditCard,
  scan_extract_text: ScanText,
  scan_pas_foto: UserSquare2,
  scan_rumus: Calculator,
  scan_translate: Languages,
  scan_buku: BookOpen,
  scan_slide: Tv,
  scan_papan_tulis: Presentation,
  scan_stempel_waktu: Clock,
  import_image: ImagePlus,
  import_file: FilePlus2,
  edit_annotate: Highlighter,
  edit_signature: PenTool,
  edit_watermark: Stamp,
  edit_smart_delete: Eraser,
  edit_remove_mark: Wand2,
  edit_restore_pic: Sparkles,
  edit_merge: Merge,
  edit_split: Scissors,
  edit_sort: ArrowUpDown,
  edit_lock: Lock,
  edit_compress: Minimize2,
  convert_word: FileText,
  convert_excel: FileSpreadsheet,
  convert_ppt: Presentation,
  convert_image: FileImage,
  convert_long_image: GalleryVerticalEnd,
  util_countcam: Hash,
  util_print: Printer,
  util_qr: QrCode,
};

interface ToolsViewProps {
  language: Language;
  onOpenScanner: (mode: ScanModeId) => void;
  onLaunchTool: (toolId: ToolId) => void;
}

export const ToolsView: React.FC<ToolsViewProps> = ({
  language,
  onOpenScanner,
  onLaunchTool,
}) => {
  const [search, setSearch] = useState('');

  const categories: Array<'scan' | 'import' | 'edit' | 'convert' | 'utilities'> = [
    'scan',
    'import',
    'edit',
    'convert',
    'utilities',
  ];

  const filteredByCategory = useMemo(() => {
    // Tokenized AND (same semantics as GlobalSearch): every word must match
    // some field, so multi-word queries work across label/description.
    const tokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return categories.map((cat) => ({
      cat,
      items: TOOL_CATALOG.filter((t) => {
        if (t.category !== cat) return false;
        if (!tokens.length) return true;
        const haystacks = [t.label.en, t.label.id, t.desc.en, t.desc.id];
        return tokens.every((tok) => haystacks.some((h) => h.toLowerCase().includes(tok)));
      }),
    }));
  }, [search]);

  const totalFiltered = filteredByCategory.reduce((n, c) => n + c.items.length, 0);

  return (
    <div className="space-y-6">
      <div className="relative">
        <Search className="w-4 h-4 text-zinc-400 dark:text-[#d6d6d5] absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label={UI_TEXT.tools.searchTools[language]}
          placeholder={UI_TEXT.tools.searchTools[language]}
          className="w-full min-h-[44px] bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] pl-10 pr-4 text-sm text-[#040404] dark:text-[#f9f8f9] placeholder:text-zinc-400 dark:placeholder:text-[#d6d6d5]/70 focus:outline-none focus:border-[#040404] dark:focus:border-[#a3cfff]"
        />
      </div>

      {totalFiltered === 0 && (
        <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-8 text-center space-y-3">
          <p className="text-sm text-zinc-500 dark:text-[#d6d6d5]">
            {language === 'id' ? 'Tidak ada alat yang cocok.' : 'No tools match your search.'}
          </p>
          <button
            type="button"
            onClick={() => setSearch('')}
            className="min-h-[44px] px-5 rounded-full border border-zinc-300 dark:border-[#2d2d2d] bg-white dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] text-xs font-medium"
          >
            {language === 'id' ? 'Hapus pencarian' : 'Clear search'}
          </button>
        </div>
      )}

      {filteredByCategory.map(({ cat, items }) => {
        if (items.length === 0) return null;
        return (
          <section
            key={cat}
            className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 sm:p-6"
          >
            <h2 className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9] mb-4">
              {UI_TEXT.tools.categories[cat][language]}
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-px bg-zinc-200 dark:bg-[#1d1d1d] border border-zinc-200 dark:border-[#1d1d1d]">
              {items.map((tool) => {
                const Icon = TOOL_ICONS[tool.id];
                return (
                  <button
                    key={tool.id}
                    type="button"
                    onClick={() =>
                      tool.scanMode ? onOpenScanner(tool.scanMode) : onLaunchTool(tool.id)
                    }
                    className="flex items-start gap-3.5 bg-zinc-50 dark:bg-[#000000] hover:bg-white dark:hover:bg-[#121212] p-4 sm:p-5 text-left transition-colors min-h-[88px]"
                  >
                    <div className="flex h-9 w-9 items-center justify-center border border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] text-[#040404] dark:text-[#f9f8f9] shrink-0 mt-0.5">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <p className="text-[13px] font-medium text-[#040404] dark:text-[#f9f8f9] leading-snug">
                        {tool.label[language]}
                      </p>
                      <p className="text-xs text-zinc-600 dark:text-[#d6d6d5] leading-relaxed">
                        {tool.desc[language]}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
};
