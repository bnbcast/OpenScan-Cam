import jsQR from 'jsqr';
import {
  create,
  evaluateDependencies,
  addDependencies,
  subtractDependencies,
  multiplyDependencies,
  divideDependencies,
  unaryMinusDependencies,
  unaryPlusDependencies,
  modDependencies,
  sqrtDependencies,
  powDependencies,
  absDependencies,
  logDependencies,
  expDependencies,
  sinDependencies,
  cosDependencies,
  tanDependencies,
  asinDependencies,
  acosDependencies,
  atanDependencies,
  atan2Dependencies,
  log10Dependencies,
  log2Dependencies,
  floorDependencies,
  ceilDependencies,
  roundDependencies,
  minDependencies,
  maxDependencies,
  signDependencies,
  cbrtDependencies,
  piDependencies,
  eDependencies,
  tauDependencies,
} from 'mathjs/number';
import { loadImageElement } from './imageEngine';
import type { TextLineBox } from './scanKernels';
import { runDetectTextLinesWorker } from './scanWorkerClient';

export interface MathSolution {
  result: string;
  simplified: string;
  steps: string[];
  error?: string;
}

export interface StructuredDocumentFields {
  niks: string[];
  currencies: string[];
  dates: string[];
  emails: string[];
  urls: string[];
}

const MAX_MATH_INPUT_LENGTH = 200;
// Subset math instance (number-only): the full mathjs root import drags in
// Units/Matrices/decimal (~660 KB) for the two operations used here. Bare
// evaluateDependencies alone throws "Undefined function sqrt", hence the
// explicit function dependencies. Immutable after creation; evaluate is
// synchronous, so the guards below are the real DoS defense.
const mathInstance = create({
  evaluateDependencies,
  addDependencies,
  subtractDependencies,
  multiplyDependencies,
  divideDependencies,
  unaryMinusDependencies,
  unaryPlusDependencies,
  modDependencies,
  sqrtDependencies,
  powDependencies,
  absDependencies,
  logDependencies,
  expDependencies,
  sinDependencies,
  cosDependencies,
  tanDependencies,
  asinDependencies,
  acosDependencies,
  atanDependencies,
  atan2Dependencies,
  log10Dependencies,
  log2Dependencies,
  floorDependencies,
  ceilDependencies,
  roundDependencies,
  minDependencies,
  maxDependencies,
  signDependencies,
  cbrtDependencies,
  piDependencies,
  eDependencies,
  tauDependencies,
});
const evaluate = (expr: string, scope?: Record<string, unknown>) =>
  scope ? mathInstance.evaluate(expr, scope) : mathInstance.evaluate(expr);

// Allocators in mathjs evaluate: range/ones/zeros/identity/matrix/resize/
// kron/eye/repmat/linspace/sparse. ':' is mathjs range syntax (e.g. 1:1e9).
// evaluate/concat block the verified nested-eval bypass:
// evaluate(concat("ra","nge(1,1e9)")). The lookarounds use LETTER boundaries
// (not \b) so digit-prefixed forms like "2range(1,3)" — implicit
// multiplication, no word boundary between digit and letter — are blocked
// too. Runs before every evaluate, including draft-restore paths that
// bypass the input element. Trade-off: colon ratios (1:2) are sacrificed.
const UNSUPPORTED_MATH_RE =
  /(?<![A-Za-z])(?:range|ones|zeros|identity|matrix|evaluate|concat|resize|kron|eye|repmat|linspace|sparse)(?![A-Za-z])|:/i;
// Array/matrix literals allocate result arrays; equations are scalar-only.
const ARRAY_MATH_RE = /[\[\]]/;
// Chained powers (9^9^9) evaluate to Infinity fast but used to hang
// simplify() forever; simplify is no longer called at all (it was cosmetic
// step text). Constant exponents are capped so 2^1000000-class inputs are
// rejected up front instead of relying on float overflow.
const CHAINED_POW_RE = /\^[^()\n]*\^/;
function hasOversizedExponent(expr: string): boolean {
  const re = /\^\s*\(?\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr)) !== null) {
    const exp = Number(m[1]);
    if (Number.isFinite(exp) && Math.abs(exp) > 64) return true;
  }
  return false;
}

export function solveMathExpression(input: string): MathSolution {
  if (typeof input !== 'string') {
    return { result: '', simplified: '', steps: [], error: 'Enter an equation or expression.' };
  }
  const cleaned = input
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/π/g, 'pi')
    .replace(/√\(/g, 'sqrt(')
    .trim();

  if (!cleaned) {
    return { result: '', simplified: '', steps: [], error: 'Enter an equation or expression.' };
  }
  if (cleaned.length > MAX_MATH_INPUT_LENGTH) {
    return { result: '', simplified: '', steps: [], error: `Expression too long (max ${MAX_MATH_INPUT_LENGTH} characters).` };
  }
  if (UNSUPPORTED_MATH_RE.test(cleaned)) {
    return { result: '', simplified: '', steps: [], error: 'Matrix/range expressions are not supported.' };
  }
  if (ARRAY_MATH_RE.test(cleaned) || CHAINED_POW_RE.test(cleaned) || hasOversizedExponent(cleaned)) {
    return { result: '', simplified: '', steps: [], error: 'Expression is too large or unsupported.' };
  }

  try {
    // Support percentage expressions like "15% of 240" or "200 + 10%"
    const pctOfMatch = cleaned.match(/^([\d.]+)\s*%\s*(?:of|dari)\s*([\d.]+)$/i);
    if (pctOfMatch) {
      const pct = Number(pctOfMatch[1]);
      const base = Number(pctOfMatch[2]);
      const val = (pct / 100) * base;
      return {
        result: String(Number(val.toFixed(6))),
        simplified: `(${pct} / 100) * ${base}`,
        steps: [`Step 1: Convert ${pct}% -> ${(pct / 100).toFixed(4)}`, `Step 2: Multiply by ${base} = ${Number(val.toFixed(6))}`],
      };
    }

    const normalizedPct = cleaned.replace(/(\d+(?:\.\d+)?)\s*%/g, '($1/100)');

    if (normalizedPct.includes('=')) {
      const parts = normalizedPct.split('=');
      const lhs = parts[0];
      const rhs = parts.slice(1).join('=');

      // Single-variable solver for x (linear or quadratic)
      // Letter boundaries (not \b): "2x+4=10" must match — \b fails between
      // digit and letter, while (?<![A-Za-z])x(?![A-Za-z]) still excludes
      // identifiers like "exp"/"max" that merely contain x.
      if (/(?<![A-Za-z])x(?![A-Za-z])/i.test(normalizedPct)) {
        const expr = `(${lhs}) - (${rhs})`;
        const f0 = Number(evaluate(expr, { x: 0 }));
        const f1 = Number(evaluate(expr, { x: 1 }));
        const fm1 = Number(evaluate(expr, { x: -1 }));

        // Quadratic coefficients via finite differences: f(x) = a*x^2 + b*x + c
        const c = f0;
        const a = (f1 + fm1 - 2 * c) / 2;
        const b = (f1 - fm1) / 2;

        // Verify candidate matches f(2) before confirming polynomial degree <= 2
        const f2 = Number(evaluate(expr, { x: 2 }));
        const polyCheck = Math.abs(4 * a + 2 * b + c - f2) < 1e-6;

        if (polyCheck && Math.abs(a) > 1e-8) {
          const disc = b * b - 4 * a * c;
          const fmt = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4))));
          const steps = [
            `Standard form: ${fmt(a)}x^2 + (${fmt(b)})x + (${fmt(c)}) = 0`,
            `Discriminant Δ = b^2 - 4ac = ${fmt(disc)}`,
          ];
          if (disc > 1e-9) {
            const x1 = (-b + Math.sqrt(disc)) / (2 * a);
            const x2 = (-b - Math.sqrt(disc)) / (2 * a);
            steps.push(`x1 = (-b + √Δ) / 2a = ${fmt(x1)}`, `x2 = (-b - √Δ) / 2a = ${fmt(x2)}`);
            return {
              result: `x₁ = ${fmt(x1)}, x₂ = ${fmt(x2)}`,
              simplified: `${expr} = 0`,
              steps,
            };
          } else if (Math.abs(disc) <= 1e-9) {
            const x0 = -b / (2 * a);
            steps.push(`Double root x = -b / 2a = ${fmt(x0)}`);
            return {
              result: `x = ${fmt(x0)}`,
              simplified: `${expr} = 0`,
              steps,
            };
          } else {
            const realPart = -b / (2 * a);
            const imagPart = Math.sqrt(-disc) / (2 * a);
            steps.push(`Complex conjugate roots: ${fmt(realPart)} ± ${fmt(imagPart)}i`);
            return {
              result: `x = ${fmt(realPart)} ± ${fmt(imagPart)}i`,
              simplified: `${expr} = 0`,
              steps,
            };
          }
        }

        if (polyCheck && Math.abs(b) > 1e-9) {
          const xVal = -c / b;
          const resNum = Number.isInteger(xVal) ? xVal : Number(xVal.toFixed(4));
          return {
            result: `x = ${resNum}`,
            simplified: `${expr} = 0`,
            steps: [
              `Move terms to left side: ${expr} = 0`,
              `Linear form: ${Number(b.toFixed(4))}x + (${Number(c.toFixed(4))}) = 0`,
              `Divide by ${Number(b.toFixed(4))}: x = ${resNum}`,
            ],
          };
        }
      }

      const lVal = evaluate(lhs);
      const rVal = evaluate(rhs);
      return {
        result: `${String(lVal)} = ${String(rVal)} (${lVal === rVal ? 'True' : 'False'})`,
        simplified: `${lhs} = ${rhs}`,
        steps: [`Left = ${String(lVal)}`, `Right = ${String(rVal)}`],
      };
    }

    const evaluated = evaluate(normalizedPct);
    // No simplify(): it could hang for minutes on chained powers / long
    // percent chains (sync main thread, uninterruptible). The normalized
    // expression (percent-expanded) is the step text.
    const simplifiedStr = normalizedPct;
    if (Array.isArray(evaluated) || (evaluated !== null && typeof evaluated === 'object')) {
      return { result: '', simplified: '', steps: [], error: 'Array/matrix results are not supported.' };
    }
    const formatted =
      typeof evaluated === 'number' ? String(Number(evaluated.toFixed(6))) : String(evaluated);
    if (formatted.length > 500) {
      return { result: '', simplified: '', steps: [], error: 'Result is too large.' };
    }
    return {
      result: formatted,
      simplified: simplifiedStr,
      steps: [`Simplified: ${simplifiedStr}`, `Evaluated = ${formatted}`],
    };
  } catch (err) {
    return {
      result: '',
      simplified: '',
      steps: [],
      error: err instanceof Error ? err.message : 'Unable to parse expression',
    };
  }
}

export async function decodeQrFromImageUrl(src: string): Promise<string | null> {
  const img = await loadImageElement(src);
  const maxDim = 900;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 400, img.naturalHeight || 400));
  const w = Math.max(64, Math.round((img.naturalWidth || 400) * scale));
  const h = Math.max(64, Math.round((img.naturalHeight || 400) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const code = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
  canvas.width = 1;
  canvas.height = 1;
  return code ? code.data : null;
}

export function decodeQrFromVideoFrame(video: HTMLVideoElement): string | null {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  try {
    // Clamp BOTH dims (aspect-preserving): an extreme aspect must never
    // produce a 0-height canvas (getImageData throws) or a huge one.
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.max(2, Math.round(video.videoWidth * scale));
    const h = Math.max(2, Math.round(video.videoHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    // attemptBoth: inverted (white-on-black) codes must decode live too, not
    // only from gallery images. Callers throttle frame rate to bound cost.
    const code = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
    canvas.width = 1;
    canvas.height = 1;
    return code ? code.data : null;
  } catch {
    return null;
  }
}

export async function extractLocalTextMetrics(src: string): Promise<{
  detectedLines: number;
  estimatedWords: number;
  contrastScore: number;
  lineBoxes: TextLineBox[];
  suggestedText: string;
}> {
  const img = await loadImageElement(src);
  const w = 260;
  const h = Math.max(100, Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * w));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;

  let activeRows = 0;
  let minL = 255;
  let maxL = 0;

  for (let y = 0; y < h; y++) {
    let darkPixels = 0;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      if (lum < minL) minL = lum;
      if (lum > maxL) maxL = lum;
      if (lum < 140) darkPixels++;
    }
    if (darkPixels > 4 && darkPixels < w * 0.85) {
      activeRows++;
    }
  }

  const lineBoxes = await runDetectTextLinesWorker(data, w, h);
  canvas.width = 1;
  canvas.height = 1;

  const detectedLines = Math.max(1, lineBoxes.length);
  const estimatedWords = Math.max(3, Math.round((activeRows * 1.45) / 2));
  const contrastScore = Math.round(((maxL - minL) / 255) * 100);

  return {
    detectedLines,
    estimatedWords,
    contrastScore,
    lineBoxes,
    suggestedText: `Detected ${detectedLines} text line blocks (~${estimatedWords} words, ${contrastScore}% contrast).\nReview or paste text below to index for offline search:`,
  };
}

export function parseStructuredDocumentFields(text: string): StructuredDocumentFields {
  if (typeof text !== 'string' || !text) {
    return { niks: [], currencies: [], dates: [], emails: [], urls: [] };
  }
  const niks = Array.from(new Set(text.match(/\b\d{16}\b/g) || []));
  const currencies = Array.from(
    new Set(text.match(/(?:Rp\.?\s?[\d.,]+|\$\s?[\d.,]+)/gi) || [])
  );
  const dates = Array.from(
    new Set(
      text.match(
        /\b(?:\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|Mei|May|Jun|Jul|Agu|Aug|Sep|Okt|Oct|Nov|Des|Dec)[a-z]*\s+\d{4})\b/gi
      ) || []
    )
  );
  const emails = Array.from(
    new Set(text.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi) || [])
  );
  const urls = Array.from(new Set(text.match(/https?:\/\/[^\s]+/gi) || []));
  return { niks, currencies, dates, emails, urls };
}

// 150 curated offline Indonesian <-> English document, campus, KTP, legal, and receipt phrases
const OFFLINE_DICT: Array<[string, string]> = [
  ['kartu tanda penduduk', 'resident identity card'],
  ['nomor induk kependudukan', 'national identity number'],
  ['nomor induk mahasiswa', 'student identification number'],
  ['surat keterangan catatan kepolisian', 'police clearance certificate'],
  ['surat keterangan domisili', 'certificate of domicile'],
  ['surat keterangan sehat', 'medical health certificate'],
  ['surat keterangan', 'official certificate letter'],
  ['surat keputusan', 'official decree'],
  ['surat kuasa', 'power of attorney'],
  ['surat tugas', 'assignment letter'],
  ['surat permohonan', 'application letter'],
  ['surat perjanjian', 'agreement letter'],
  ['surat pernyataan', 'declaration letter'],
  ['surat undangan', 'invitation letter'],
  ['surat jalan', 'delivery order'],
  ['akta kelahiran', 'birth certificate'],
  ['kartu keluarga', 'family card'],
  ['surat izin mengemudi', 'driver license'],
  ['paspor republik indonesia', 'indonesian passport'],
  ['ijazah kelulusan', 'graduation diploma'],
  ['transkrip nilai', 'academic transcript'],
  ['kartu hasil studi', 'semester grade report'],
  ['kartu rencana studi', 'course registration card'],
  ['tanda tangan basah', 'wet ink signature'],
  ['tanda tangan elektronik', 'electronic signature'],
  ['tanda tangan', 'signature'],
  ['tempat tanggal lahir', 'place and date of birth'],
  ['tanggal lahir', 'date of birth'],
  ['jenis kelamin', 'gender'],
  ['golongan darah', 'blood type'],
  ['status perkawinan', 'marital status'],
  ['belum kawin', 'unmarried'],
  ['sudah kawin', 'married'],
  ['kewarganegaraan', 'nationality'],
  ['berlaku hingga', 'valid until'],
  ['seumur hidup', 'lifetime valid'],
  ['nama lengkap', 'full name'],
  ['alamat lengkap', 'full address'],
  ['provinsi', 'province'],
  ['kabupaten', 'regency'],
  ['kecamatan', 'district'],
  ['kelurahan', 'sub-district'],
  ['kode pos', 'postal code'],
  ['nomor telepon', 'phone number'],
  ['alamat email', 'email address'],
  ['total pembayaran', 'total payment'],
  ['total bayar', 'total payment'],
  ['metode pembayaran', 'payment method'],
  ['uang tunai', 'cash'],
  ['kartu debit', 'debit card'],
  ['kartu kredit', 'credit card'],
  ['transfer bank', 'bank transfer'],
  ['pajak pertambahan nilai', 'value added tax'],
  ['biaya admin', 'administration fee'],
  ['potongan harga', 'discount'],
  ['harga satuan', 'unit price'],
  ['jumlah barang', 'item quantity'],
  ['tanggal transaksi', 'transaction date'],
  ['nomor faktur', 'invoice number'],
  ['faktur pajak', 'tax invoice'],
  ['bukti pembayaran', 'payment receipt'],
  ['tanda terima', 'receipt'],
  ['kwitansi', 'receipt'],
  ['faktur', 'invoice'],
  ['tagihan', 'bill'],
  ['jatuh tempo', 'due date'],
  ['lunas', 'paid in full'],
  ['belum lunas', 'unpaid balance'],
  ['mohon perhatian', 'attention please'],
  ['terima kasih', 'thank you'],
  ['dengan hormat', 'sincerely'],
  ['hormat kami', 'best regards'],
  ['mengetahui', 'acknowledged by'],
  ['disetujui oleh', 'approved by'],
  ['diperiksa oleh', 'verified by'],
  ['dibuat oleh', 'prepared by'],
  ['kepada yth', 'dear sir or madam'],
  ['perihal', 'subject'],
  ['lampiran', 'attachment'],
  ['halaman', 'page'],
  ['dokumen resmi', 'official document'],
  ['dokumen rahasia', 'confidential document'],
  ['dokumen', 'document'],
  ['rahasia', 'confidential'],
  ['salinan', 'copy'],
  ['asli', 'original'],
  ['universitas', 'university'],
  ['politeknik', 'polytechnic'],
  ['fakultas', 'faculty'],
  ['jurusan', 'department'],
  ['program studi', 'study program'],
  ['mahasiswa', 'university student'],
  ['dosen pembimbing', 'academic advisor'],
  ['kuliah', 'lecture'],
  ['jadwal ujian', 'exam schedule'],
  ['tugas akhir', 'final thesis'],
  ['skripsi', 'undergraduate thesis'],
  ['laporan praktikum', 'laboratory report'],
  ['laporan keuangan', 'financial report'],
  ['laporan', 'report'],
  ['persamaan kuadrat', 'quadratic equation'],
  ['persamaan linear', 'linear equation'],
  ['persamaan', 'equation'],
  ['rumus', 'formula'],
  ['jawaban', 'answer'],
  ['kesimpulan', 'conclusion'],
  ['ringkasan', 'summary'],
  ['daftar isi', 'table of contents'],
  ['daftar pustaka', 'bibliography'],
  ['kontrak kerja', 'employment contract'],
  ['kontrak', 'contract'],
  ['peraturan', 'regulation'],
  ['kebijakan privasi', 'privacy policy'],
  ['syarat dan ketentuan', 'terms and conditions'],
  ['identitas', 'identity'],
  ['ktp', 'id card'],
  ['nik', 'national id'],
  ['nim', 'student id'],
  ['nip', 'employee id'],
  ['npwp', 'tax id'],
  ['pekerjaan', 'occupation'],
  ['agama', 'religion'],
  ['laki-laki', 'male'],
  ['perempuan', 'female'],
  ['sekolah menengah', 'high school'],
  ['sekolah', 'school'],
  ['perpustakaan', 'library'],
  ['laboratorium', 'laboratory'],
  ['rumah sakit', 'hospital'],
  ['puskesmas', 'community clinic'],
  ['resep dokter', 'medical prescription'],
  ['apotek', 'pharmacy'],
  ['dosis', 'dosage'],
  ['setiap hari', 'daily'],
  ['sesudah makan', 'after meal'],
  ['sebelum makan', 'before meal'],
  ['peringatan', 'warning'],
  ['penting', 'important'],
  ['wajib diisi', 'required field'],
  ['pengiriman', 'shipping'],
  ['penerima', 'recipient'],
  ['pengirim', 'sender'],
  ['berat bersih', 'net weight'],
  ['tanggal kadaluarsa', 'expiration date'],
  ['stempel', 'stamp'],
  ['cap resmi', 'official seal'],
  ['materai', 'duty stamp'],
  ['pengesahan', 'ratification'],
  ['berkas', 'file'],
  ['arsip', 'archive'],
];

// Per-direction source-length ordering: longest source phrase first, so
// "surat keterangan domisili" wins over its prefix "surat keterangan".
// (The old max(id,en) key let short ID phrases with long English glosses
// outrank longer ID phrases containing them, producing hybrid output.)
const SORTED_BY_ID = [...OFFLINE_DICT].sort((a, b) => b[0].length - a[0].length);
const SORTED_BY_EN = [...OFFLINE_DICT].sort((a, b) => b[1].length - a[1].length);

function preserveCase(source: string, replacement: string): string {
  if (source === source.toUpperCase() && source.length > 1) return replacement.toUpperCase();
  if (source[0] && source[0] === source[0].toUpperCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

export function translateOfflineText(text: string, direction: 'id_to_en' | 'en_to_id'): string {
  if (typeof text !== 'string' || !text) return '';
  // Single leftmost-longest pass: one alternation regex ordered by source
  // length. Sequential per-phrase passes mis-segment overlapping phrases
  // (e.g. "tax invoice number" -> "tax nomor faktur" because the shorter
  // "invoice" matched first); a single pass picks the longest match at
  // each position and never rescans replacement text.
  const sorted = direction === 'id_to_en' ? SORTED_BY_ID : SORTED_BY_EN;
  const lookup = new Map<string, string>();
  for (const [idPhrase, enPhrase] of sorted) {
    const src = direction === 'id_to_en' ? idPhrase : enPhrase;
    const dst = direction === 'id_to_en' ? enPhrase : idPhrase;
    const key = src.toLowerCase();
    if (!lookup.has(key)) lookup.set(key, dst);
  }
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = [...lookup.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
  const regex = new RegExp(`\\b(?:${pattern})\\b`, 'gi');
  return text.replace(regex, (match) => preserveCase(match, lookup.get(match.toLowerCase()) ?? match));
}
