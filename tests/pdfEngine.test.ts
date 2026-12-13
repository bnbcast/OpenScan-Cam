// Exporter security tests (adversarial fixtures): RTF/CSV/HTML escaping,
// formula-injection neutralization (incl. leading-whitespace bypass), and
// filename sanitization. The DOM download sink is stubbed to capture blobs.
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import type { DocumentItem } from '../src/types/app';

let capturedBlob: Blob | null = null;

before(() => {
  // Minimal DOM stubs: triggerBlobDownload only needs createElement('a'),
  // body append/remove, URL.createObjectURL/revokeObjectURL.
  capturedBlob = null;
  const fakeAnchor = {
    href: '',
    download: '',
    click() {
      /* noop */
    },
  };
  (globalThis as any).document = {
    createElement: () => fakeAnchor,
    body: { appendChild() {}, removeChild() {} },
  };
  (globalThis as any).URL.createObjectURL = (blob: Blob) => {
    capturedBlob = blob;
    return 'blob:stub';
  };
  (globalThis as any).URL.revokeObjectURL = () => undefined;
});

function makeDoc(overrides: Partial<DocumentItem> = {}): DocumentItem {
  return {
    id: 'doc-test',
    folderId: null,
    title: 'A {B} \\ <C>',
    kind: 'doc',
    scanMode: 'document',
    pageCount: 1,
    sizeBytes: 1234,
    thumbDataUrl: 'data:image/jpeg;base64,/9j/abc',
    pages: [
      {
        id: 'pg-1',
        pageIndex: 0,
        imageDataUrl: 'data:image/jpeg;base64,/9j/abc',
        ocrText: '=2+5\n{inject} <script>alert(1)</script> é😀',
        width: 800,
        height: 1000,
      },
    ],
    isLocked: false,
    starred: false,
    deletedAt: null,
    lastOpenedAt: 0,
    createdAt: 0,
    ...overrides,
  } as DocumentItem;
}

describe('escapeRtf', () => {
  it('escapes braces/backslash and unicode, emits surrogate pairs for astral', async () => {
    const { escapeRtf } = await import('../src/services/pdfEngine');
    const out = escapeRtf('A {B} \\ é😀');
    assert.match(out, /\\\{B\\\}/);
    assert.match(out, /\\\\/);
    assert.match(out, /\\u233\?/);
    // 😀 U+1F600 -> surrogate pair escapes, never a raw lone surrogate.
    assert.match(out, /\\u-10179\?\\u-8704\?/);
    assert.ok(!out.includes('{B}'));
  });
});

describe('escapeHtml', () => {
  it('escapes &, <, >, " in the right order (no double-escaping)', async () => {
    const { escapeHtml } = await import('../src/services/pdfEngine');
    assert.equal(escapeHtml('<a & "b">'), '&lt;a &amp; &quot;b&quot;&gt;');
    assert.equal(escapeHtml('&#34;'), '&amp;#34;');
  });
});

describe('exportAsExcelCsv', () => {
  it('writes BOM, quotes every cell, neutralizes leading-space formulas', async () => {
    const { exportAsExcelCsv } = await import('../src/services/pdfEngine');
    const doc = makeDoc({
      title: 'T',
      pages: [
        {
          id: 'pg-1',
          pageIndex: 0,
          imageDataUrl: 'data:image/jpeg;base64,/9j/abc',
          ocrText: '=2+5\n =cmd|evil\nplain',
          width: 10,
          height: 10,
        },
      ],
    } as Partial<DocumentItem>);
    exportAsExcelCsv(doc);
    assert.ok(capturedBlob, 'blob captured');
    const bytes = new Uint8Array(await capturedBlob!.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM');
    const text = new TextDecoder().decode(bytes);
    assert.match(text, /"'=2\+5"/);
    assert.match(text, /"' =cmd\|evil"/, 'leading-space formula must be neutralized');
    assert.match(text, /"plain"/);
  });
});

describe('exportAsPptHtmlSlides', () => {
  it('escapes title/OCR and cannot break out of the img src attribute', async () => {
    const { exportAsPptHtmlSlides } = await import('../src/services/pdfEngine');
    const doc = makeDoc({
      title: '<script>alert(1)</script>',
      pages: [
        {
          id: 'pg-1',
          pageIndex: 0,
          imageDataUrl: 'x" onerror="alert(1)',
          ocrText: '<b>bold</b> &#34;',
          width: 10,
          height: 10,
        },
      ],
    } as Partial<DocumentItem>);
    exportAsPptHtmlSlides(doc);
    const html = await capturedBlob!.text();
    assert.ok(!html.includes('<script>alert(1)</script>'), 'no live script tag');
    assert.match(html, /&lt;b&gt;bold&lt;\/b&gt;/);
    assert.match(html, /&amp;#34;/);
    assert.ok(!html.includes('src="x" onerror="'), 'attribute breakout must be escaped');
    assert.match(html, /&quot;/);
  });
});

describe('safeFileName', () => {
  it('strips traversal and unsafe characters', async () => {
    const { safeFileName } = await import('../src/services/pdfEngine');
    assert.equal(safeFileName('../../etc/passwd'), 'etc_passwd');
    assert.equal(safeFileName('a b{c}'), 'a_b_c');
    assert.equal(safeFileName(''), 'openscan_export');
  });
});

describe('exportAsWordRtf', () => {
  it('produces a structurally sound RTF document', async () => {
    const { exportAsWordRtf } = await import('../src/services/pdfEngine');
    exportAsWordRtf(makeDoc());
    const rtf = await capturedBlob!.text();
    assert.match(rtf, /^\{\\rtf1/);
    assert.match(rtf, /\\\{B\\\}/);
    assert.match(rtf, /\\u233\?/);
    assert.ok(!rtf.includes('{inject}'), 'braces in OCR must be escaped');
  });
});
