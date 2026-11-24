import React, { useMemo, useState } from 'react';
import { FileText, Folder, Search, Wrench, X } from 'lucide-react';
import { TOOL_CATALOG } from '../i18n/translations';
import { formatBytes } from '../services/imageEngine';
import type { DocumentItem, FolderItem, Language, ToolId } from '../types/app';

interface GlobalSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  language: Language;
  documents: DocumentItem[];
  folders: FolderItem[];
  onOpenDocument: (doc: DocumentItem) => void;
  onSelectFolder: (folderId: string) => void;
  onLaunchTool: (toolId: ToolId) => void;
}

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
  isOpen,
  onClose,
  language,
  documents,
  folders,
  onOpenDocument,
  onSelectFolder,
  onLaunchTool,
}) => {
  const [query, setQuery] = useState('');

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchedDocs = documents
      .filter((d) => {
        if (!q) return true;
        const ocr = d.pages.map((p) => p.ocrText).join(' ').toLowerCase();
        return d.title.toLowerCase().includes(q) || ocr.includes(q);
      })
      .slice(0, 6);

    const matchedFolders = folders
      .filter((f) => !q || f.name.toLowerCase().includes(q))
      .slice(0, 4);

    const matchedTools = TOOL_CATALOG.filter((t) => {
      if (!q) return false;
      return (
        t.label.en.toLowerCase().includes(q) ||
        t.label.id.toLowerCase().includes(q) ||
        t.desc.en.toLowerCase().includes(q) ||
        t.desc.id.toLowerCase().includes(q)
      );
    }).slice(0, 6);

    return { matchedDocs, matchedFolders, matchedTools };
  }, [query, documents, folders]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#FAFAFA] dark:bg-[#000000]">
      <div className="flex items-center gap-2 border-b border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] px-4 py-2.5">
        <Search className="w-5 h-5 text-zinc-400 dark:text-[#d6d6d5] shrink-0" />
        <input
          type="text"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={
            language === 'id'
              ? 'Cari file, teks OCR, folder, atau alat...'
              : 'Search files, OCR text, folders, or tools...'
          }
          className="w-full bg-transparent text-sm text-[#040404] dark:text-[#f9f8f9] placeholder:text-zinc-400 dark:placeholder:text-[#d6d6d5]/70 focus:outline-none min-h-[44px]"
        />
        <button
          type="button"
          onClick={onClose}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-zinc-500 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#161616]"
          aria-label="Close Search"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 max-w-4xl w-full mx-auto space-y-6">
        {results.matchedTools.length > 0 && (
          <section>
            <h3 className="text-xs font-medium text-zinc-500 dark:text-[#d6d6d5] mb-2">
              {language === 'id' ? 'Alat Offline' : 'Offline Tools'}
            </h3>
            <div className="divide-y divide-zinc-200 dark:divide-[#1d1d1d] bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d]">
              {results.matchedTools.map((tool) => (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => {
                    onClose();
                    onLaunchTool(tool.id);
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-zinc-50 dark:hover:bg-[#121212] min-h-[56px]"
                >
                  <div className="flex h-9 w-9 items-center justify-center border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] shrink-0">
                    <Wrench className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9] truncate">
                      {tool.label[language]}
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-[#d6d6d5] truncate">
                      {tool.desc[language]}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {results.matchedFolders.length > 0 && (
          <section>
            <h3 className="text-xs font-medium text-zinc-500 dark:text-[#d6d6d5] mb-2">
              {language === 'id' ? 'Folder' : 'Folders'}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {results.matchedFolders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => {
                    onClose();
                    onSelectFolder(folder.id);
                  }}
                  className="flex items-center gap-3 bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] px-4 py-3 text-left hover:bg-zinc-50 dark:hover:bg-[#121212] min-h-[52px]"
                >
                  <Folder className="w-4 h-4 shrink-0 text-[#0369a1] dark:text-[#a3cfff]" />
                  <span className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9] truncate">
                    {folder.name}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        <section>
          <h3 className="text-xs font-medium text-zinc-500 dark:text-[#d6d6d5] mb-2">
            {language === 'id' ? 'Dokumen & Indeks Teks OCR' : 'Documents & OCR Text Index'}
          </h3>
          {results.matchedDocs.length === 0 ? (
            <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-6 text-center text-sm text-zinc-500 dark:text-[#d6d6d5]">
              {language === 'id' ? 'Tidak ada hasil ditemukan.' : 'No matching documents found.'}
            </div>
          ) : (
            <div className="divide-y divide-zinc-200 dark:divide-[#1d1d1d] bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d]">
              {results.matchedDocs.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenDocument(doc);
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-zinc-50 dark:hover:bg-[#121212] min-h-[64px]"
                >
                  <img
                    src={doc.thumbDataUrl}
                    alt={doc.title}
                    className="h-11 w-9 object-cover border border-zinc-200 dark:border-[#1d1d1d] shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9] truncate">
                      {doc.title}
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-[#d6d6d5] font-mono truncate">
                      {doc.pageCount} {language === 'id' ? 'hal' : 'pg'} · {formatBytes(doc.sizeBytes)}
                      {doc.pages[0]?.ocrText ? ` · ${doc.pages[0].ocrText.slice(0, 48)}` : ''}
                    </p>
                  </div>
                  <FileText className="w-4 h-4 text-zinc-400 dark:text-[#d6d6d5] shrink-0" />
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
