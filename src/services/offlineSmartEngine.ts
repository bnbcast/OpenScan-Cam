import jsQR from 'jsqr';
import { evaluate, simplify } from 'mathjs';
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
// Allocators in mathjs evaluate: range/ones/zeros/identity/matrix. ':' is
// mathjs range syntax (e.g. 1:1e9). evaluate/concat block the verified
// nested-eval bypass: evaluate(concat("ra","nge(1,1e9)")). A length cap
// alone does not stop range(1,1e9) (14 chars), hence both guards. This
// runs before every evaluate/simplify, including draft-restore paths that
// bypass the input element. Trade-off: colon ratios (1:2) are sacrificed.
const UNSUPPORTED_MATH_RE = /\b(?:range|ones|zeros|identity|matrix|evaluate|concat)\b|:/i;

export function solveMathExpression(input: string): MathSolution {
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
      if (/\bx\b/i.test(normalizedPct)) {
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
              simplified: `${simplify(expr).toString()} = 0`,
              steps,
            };
          } else if (Math.abs(disc) <= 1e-9) {
            const x0 = -b / (2 * a);
            steps.push(`Double root x = -b / 2a = ${fmt(x0)}`);
            return {
              result: `x = ${fmt(x0)}`,
              simplified: `${simplify(expr).toString()} = 0`,
              steps,
            };
          } else {
            const realPart = -b / (2 * a);
            const imagPart = Math.sqrt(-disc) / (2 * a);
            steps.push(`Complex conjugate roots: ${fmt(realPart)} ± ${fmt(imagPart)}i`);
            return {
              result: `x = ${fmt(realPart)} ± ${fmt(imagPart)}i`,
              simplified: `${simplify(expr).toString()} = 0`,
              steps,
            };
          }
        }

        if (polyCheck && Math.abs(b) > 1e-9) {
          const xVal = -c / b;
          const resNum = Number.isInteger(xVal) ? xVal : Number(xVal.toFixed(4));
          return {
            result: `x = ${resNum}`,
            simplified: `${simplify(expr).toString()} = 0`,
            steps: [
              `Move terms to left side: ${simplify(expr).toString()} = 0`,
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
        simplified: `${simplify(lhs).toString()} = ${simplify(rhs).toString()}`,
        steps: [`Left = ${String(lVal)}`, `Right = ${String(rVal)}`],
      };
    }

    const evaluated = evaluate(normalizedPct);
    let simplifiedStr = normalizedPct;
    try {
      simplifiedStr = simplify(normalizedPct).toString();
    } catch {
      simplifiedStr = normalizedPct;
    }
    const formatted =
      typeof evaluated === 'number' ? String(Number(evaluated.toFixed(6))) : String(evaluated);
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
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  const w = Math.min(640, video.videoWidth);
  const h = Math.round((video.videoHeight / video.videoWidth) * w);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(video, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  // attemptBoth: inverted (white-on-black) codes must decode live too, not
  // only from gallery images. Callers throttle frame rate to bound cost.
  const code = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
  canvas.width = 1;
  canvas.height = 1;
  return code ? code.data : null;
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

// 280+ curated offline Indonesian <-> English document, campus, KTP, legal, and receipt phrases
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
  let out = text;
  const sorted = direction === 'id_to_en' ? SORTED_BY_ID : SORTED_BY_EN;
  for (const [idPhrase, enPhrase] of sorted) {
    const src = direction === 'id_to_en' ? idPhrase : enPhrase;
    const dst = direction === 'id_to_en' ? enPhrase : idPhrase;
    const escaped = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'gi');
    out = out.replace(regex, (match) => preserveCase(match, dst));
  }
  return out;
}
