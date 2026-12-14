import * as XLSX from 'xlsx';
import { Ticket } from '../types';

/**
 * Standardizes header strings to match internal keys
 * Broad coverage for Indonesian BPJS & customer care spreadsheets
 */
export function normalizeColumnKey(header: string): string {
  if (!header || typeof header !== 'string') return '';
  const raw = header.trim().toLowerCase();
  const clean = raw.replace(/[^a-z0-9]/g, '');

  // 1. Nomor Tiket
  if (
    (clean.includes('nomor') && (clean.includes('tiket') || clean.includes('ticket') || clean.includes('no') || clean.includes('lapor') || clean.includes('aduan'))) ||
    clean === 'notiket' || clean === 'tiket' || clean === 'ticketid' || clean === 'id' ||
    clean === 'kodetiket' || clean === 'ticketno' || clean === 'ticketnumber' || clean === 'noticket' ||
    clean === 'nopendaftaran' || clean === 'idpengaduan' || clean === 'kodelayanan' ||
    clean === 'nolaporan' || clean === 'nopengaduan' || clean === 'idtiket' || clean === 'notkt' || clean === 'tkt' ||
    clean === 'no' || clean === 'nomor'
  ) {
    return 'nomorTiket';
  }

  // 2. Tanggal Tiket
  if (
    clean.includes('tanggal') || clean.includes('tgl') || clean.includes('date') ||
    clean === 'waktu' || clean === 'timestamp' || clean === 'waktulapor' || clean === 'tanggallapor' ||
    clean === 'createdat' || clean === 'tglinput' || clean === 'waktuinput' || clean === 'tgltransaksi' ||
    clean === 'periode'
  ) {
    return 'tanggalTiket';
  }

  // 2b. Interaksi (placed before kategori so "Jenis Interaksi" maps to interaksi)
  if (
    clean === 'interaksi' ||
    clean === 'interkasi' ||
    ((clean.includes('interaksi') || clean.includes('interkasi')) &&
      !clean.includes('tanggal') &&
      !clean.includes('tgl')) ||
    clean === 'kanal' ||
    clean === 'channel' ||
    clean === 'kanalinteraksi' ||
    clean === 'mediainteraksi' ||
    clean === 'saluran' ||
    clean === 'sumberinteraksi'
  ) {
    return 'interaksi';
  }

  // 3. Kategori (Informasi, Permintaan, Pengaduan)
  if (
    clean === 'kategori' || clean === 'category' || clean === 'kategoritiket' || clean === 'kategorilayanan' ||
    clean === 'jenistiket' || clean === 'jenispelayanan' || clean === 'klasifikasi' || clean === 'tipe' || clean === 'tipetiket' ||
    (clean.includes('kategori') && !clean.includes('sub') && !clean.includes('pokok')) ||
    (clean.includes('category') && !clean.includes('sub')) ||
    (clean.includes('jenis') && !clean.includes('sub') && !clean.includes('pokok'))
  ) {
    return 'kategori';
  }

  // 4. Pokok Masalah
  if (
    clean.includes('pokok') || clean.includes('mainissue') || clean.includes('rootcause') ||
    clean === 'masalah' || clean === 'permasalahan' || clean === 'pokokpermasalahan' ||
    clean === 'substansi' || clean === 'hal' || clean === 'isu' || clean === 'isumasalah' ||
    clean === 'topikutama' || clean === 'pokokmasalahpengaduan'
  ) {
    return 'pokokMasalah';
  }

  // 5. Topik Masalah
  if (
    clean.includes('topik') || clean.includes('subissue') || clean.includes('subkategori') ||
    clean === 'subtopik' || clean === 'submasalah' || clean === 'rincianmasalah' ||
    clean === 'detailmasalah' || clean === 'subkategorimasalah' ||
    clean === 'rincian' || clean === 'sub'
  ) {
    return 'topikMasalah';
  }

  // 6. Isi Keluhan / Pertanyaan
  if (
    clean.includes('keluhan') || clean.includes('complaint') || clean.includes('pertanyaan') ||
    clean.includes('pesan') || clean === 'uraiankeluhan' || clean === 'deskripsikeluhan' ||
    clean === 'keluhanpeserta' || clean === 'pertanyaanpeserta' || clean === 'uraian' ||
    clean === 'deskripsi' || clean === 'isi' || clean === 'detail' || clean === 'pesanpeserta' ||
    clean === 'komplain' || clean === 'keluhanmasyarakat' || clean === 'kronologis' ||
    clean === 'kronologi' || clean === 'kasus' || clean === 'kendala' || clean === 'isimasalah' ||
    clean === 'materi'
  ) {
    return 'isiKeluhan';
  }

  // 7. Isi Jawaban / Respons Petugas
  if (
    clean.includes('jawaban') || clean.includes('respons') || clean.includes('response') ||
    clean.includes('solusi') || clean.includes('penyelesaian') || clean.includes('tanggapan') ||
    clean.includes('tindaklanjut') || clean === 'jawabanpetugas' || clean === 'uraianjawaban' ||
    clean === 'feedback' || clean === 'feedbackpetugas' || clean === 'isijawabanpetugas' ||
    clean === 'responpetugas' || clean === 'tanggapanpetugas' || clean === 'solusipetugas' ||
    clean === 'keterangan' || clean === 'penjelasan' || clean === 'tindakan' || clean === 'hasil'
  ) {
    return 'isiJawaban';
  }

  // 8. Rating / Kepuasan
  if (getRatingHeaderPriority(header) > 0) {
    return 'rating';
  }

  // 9. Nama Petugas
  if (
    clean.includes('petugas') || clean.includes('agent') || clean.includes('pic') ||
    clean.includes('penjawab') || clean.includes('operator') || clean === 'namacs' ||
    clean === 'namapetugas' || clean === 'namaagent' || clean === 'namaoperator' ||
    clean === 'cs' || clean.includes('konselor') || clean === 'user' || clean === 'username' ||
    clean === 'namauser' || (clean === 'nama' && !clean.includes('peserta')) ||
    clean === 'staff' || clean === 'namastaff'
  ) {
    return 'namaPetugas';
  }

  return clean;
}

/**
 * Extracts 2D rows from a SheetJS worksheet while preserving display text (cell.w)
 * for non-date cells so trailing zeros after dots/commas (e.g. "123.10", "123,40")
 * and leading zeros in ticket numbers are never stripped, while keeping numeric serial
 * values for date-formatted cells.
 */
export function sheetToRowsPreservingText(
  sheet: XLSX.WorkSheet,
  options?: { blankrows?: boolean }
): any[][] {
  const cellMap = new Map<string, any>();
  let maxR = -1;
  let maxC = -1;

  for (const key of Object.keys(sheet)) {
    if (key.startsWith('!')) continue;
    const cell = sheet[key];
    if (!cell) continue;
    const decoded = XLSX.utils.decode_cell(key);
    if (decoded.r > maxR) maxR = decoded.r;
    if (decoded.c > maxC) maxC = decoded.c;

    let value: any = '';
    if (cell.t === 's' || cell.t === 'str') {
      value = String(cell.v ?? cell.w ?? '');
    } else if (cell.t === 'd') {
      value = cell.v;
    } else if (cell.t === 'n') {
      const isDateFmt = cell.z ? XLSX.SSF.is_date(String(cell.z)) : false;
      if (isDateFmt) {
        value = cell.v;
      } else {
        let formatted = cell.w !== undefined && cell.w !== '' ? String(cell.w) : '';
        if (!formatted && cell.z && String(cell.z) !== 'General') {
          try {
            formatted = XLSX.SSF.format(String(cell.z), cell.v);
          } catch {
            formatted = '';
          }
        }
        value = formatted !== '' ? formatted : String(cell.v);
      }
    } else {
      value = cell.w !== undefined && cell.w !== '' ? String(cell.w) : String(cell.v ?? '');
    }
    cellMap.set(`${decoded.r}:${decoded.c}`, value);
  }

  if (maxR < 0 || maxC < 0) return [];

  const rows: any[][] = [];
  for (let r = 0; r <= maxR; r++) {
    const row: any[] = [];
    let hasContent = false;
    for (let c = 0; c <= maxC; c++) {
      const val = cellMap.has(`${r}:${c}`) ? cellMap.get(`${r}:${c}`) : '';
      if (val !== '' && val !== undefined && val !== null) {
        hasContent = true;
      }
      row.push(val);
    }
    if (hasContent || options?.blankrows === true) {
      rows.push(row);
    }
  }
  return rows;
}

/**
 * Normalizes dates coming from Excel (numeric serial, ISO string, DD/MM/YYYY, etc.)
 */
export function normalizeDate(val: any): string {
  if (!val) return new Date().toISOString().slice(0, 10);

  // If already Date object
  if (val instanceof Date) {
    if (!isNaN(val.getTime())) {
      return val.toISOString().slice(0, 10);
    }
  }

  // If Excel numeric serial date (e.g. 45200)
  if (typeof val === 'number') {
    try {
      const parsed = XLSX.SSF.parse_date_code(val);
      if (parsed) {
        const y = parsed.y;
        const m = String(parsed.m).padStart(2, '0');
        const d = String(parsed.d).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
    } catch {
      // Fallback calculation
      const date = new Date(Math.round((val - 25569) * 86400 * 1000));
      if (!isNaN(date.getTime())) return date.toISOString().slice(0, 10);
    }
  }

  const str = String(val).trim();

  // If YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }

  // If DD/MM/YYYY or DD-MM-YYYY
  const matchDmy = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (matchDmy) {
    const d = matchDmy[1].padStart(2, '0');
    const m = matchDmy[2].padStart(2, '0');
    const y = matchDmy[3];
    return `${y}-${m}-${d}`;
  }

  // Try standard Date parse
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }

  return new Date().toISOString().slice(0, 10);
}

/**
 * Scores how likely a column header represents the participant satisfaction Rating column.
 * Higher score wins so secondary/indicator columns (e.g. "Edukasi Rating", "Nilai", "Status Rating")
 * never overwrite the actual Rating column.
 */
export function getRatingHeaderPriority(header: string): number {
  if (!header || typeof header !== 'string') return 0;
  const clean = header.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!clean) return 0;

  // Exclude unrelated columns that contain "rating" or "nilai"
  if (
    clean.includes('edukasirating') ||
    clean.includes('tanggalrating') ||
    clean.includes('tglrating') ||
    clean.includes('wakturating') ||
    clean.includes('kategorirating') ||
    clean.includes('statusrating') ||
    clean.includes('keteranganrating') ||
    clean.includes('catatanrating') ||
    clean.includes('nilaiawal') ||
    clean.includes('nilaiakhir') ||
    clean.includes('nilaifinal') ||
    clean.includes('nilaikalibrasi')
  ) {
    return 0;
  }

  if (clean === 'rating') return 100;
  if (
    clean === 'ratingkepuasan' ||
    clean === 'ratingpeserta' ||
    clean === 'ratingpelayanan' ||
    clean === 'ratinglayanan' ||
    clean === 'nilaikepuasan' ||
    clean === 'skorkepuasan' ||
    clean === 'nilairating' ||
    clean === 'skorrating'
  ) {
    return 95;
  }
  if (
    clean.includes('rating') ||
    clean.includes('csat') ||
    clean.includes('bintang') ||
    clean.includes('star')
  ) {
    return 85;
  }
  if (
    clean.includes('kepuasan') ||
    clean === 'rate' ||
    clean.includes('ratekepuasan') ||
    clean.includes('ratelayanan')
  ) {
    return 75;
  }
  if (
    clean === 'survei' ||
    clean === 'survey' ||
    clean === 'hasilsurvei' ||
    clean === 'hasilsurvey' ||
    clean === 'penilaian' ||
    clean === 'penilaianpeserta' ||
    clean === 'skalakepuasan'
  ) {
    return 60;
  }
  if (clean === 'skor' || clean === 'score' || clean === 'nilai' || clean === 'poin') {
    return 40;
  }
  return 0;
}

/**
 * Scores how likely a column header represents the Ticket Number column so a generic
 * row-index column ("No", "Nomor") never overwrites "Nomor Tiket" / "No Tiket".
 */
export function getTicketNumberHeaderPriority(header: string): number {
  if (!header || typeof header !== 'string') return 0;
  const clean = header.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!clean) return 0;

  if (clean === 'nomortiket' || clean === 'notiket' || clean === 'nomorticket' || clean === 'noticket') {
    return 100;
  }
  if (
    clean === 'kodetiket' ||
    clean === 'ticketno' ||
    clean === 'ticketnumber' ||
    clean === 'ticketid' ||
    clean === 'idtiket' ||
    clean === 'notkt'
  ) {
    return 95;
  }
  if (
    clean.includes('nomor') &&
    (clean.includes('tiket') || clean.includes('ticket') || clean.includes('lapor') || clean.includes('aduan'))
  ) {
    return 90;
  }
  if (
    clean === 'nopendaftaran' ||
    clean === 'idpengaduan' ||
    clean === 'kodelayanan' ||
    clean === 'nolaporan' ||
    clean === 'nopengaduan' ||
    clean === 'tiket' ||
    clean === 'tkt'
  ) {
    return 80;
  }
  if (clean === 'id') return 40;
  if (clean === 'no' || clean === 'nomor') return 20;
  return 0;
}

/**
 * Preserves ticket number strictly as text (never coercing to number),
 * stripping optional Excel formula-text wrapper ="..." if present.
 */
export function cleanTicketNumberText(val: any): string {
  if (val === undefined || val === null) return '';
  let str = String(val).trim();
  const excelFormulaMatch = str.match(/^="([\s\S]*)"$/);
  if (excelFormulaMatch) {
    str = excelFormulaMatch[1].trim();
  }
  return str;
}

/**
 * Normalizes rating value to 1-5, returning null when 0, empty, or invalid
 * so unrated (0) rows stay null/empty (never coerced to 1) and are excluded from averages.
 */
export function normalizeRating(val: any): number | null {
  if (val === undefined || val === null || typeof val === 'boolean') return null;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val < 1 || val > 5) return null;
    return Math.round(val * 10) / 10;
  }
  const trimmed = String(val).trim();
  const lower = trimmed.toLowerCase();
  if (
    !trimmed ||
    trimmed === '-' ||
    /^-\s*\d/.test(trimmed) ||
    lower === 'null' ||
    lower === 'undefined' ||
    lower === 'n/a' ||
    lower === 'na' ||
    lower === 'kosong' ||
    lower === 'none' ||
    lower === 'tidak ada'
  ) {
    return null;
  }

  // Ignore date-like strings so dates never accidentally parse as ratings
  if (/^\d{1,4}[/-]\d{1,2}[/-]\d{2,4}/.test(trimmed)) return null;

  // Support star glyph formats such as "★★★★★" or "⭐⭐⭐⭐"
  const starMatches = trimmed.match(/[★⭐]/g);
  if (starMatches && !/[0-9]/.test(trimmed)) {
    return Math.min(5, starMatches.length);
  }

  const match = trimmed.replace(',', '.').match(/([0-9]+(?:\.[0-9]+)?)/);
  if (!match) return null;
  const parsed = parseFloat(match[1]);
  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 5) {
    return Math.round(parsed * 10) / 10;
  }
  return null;
}

/**
 * Automatically detects whether CSV uses comma (,), semicolon (;), or tab (\t)
 */
export function detectDelimiter(text: string): string {
  const firstLines = text.split(/\r\n|\r|\n/).slice(0, 5).join('\n');
  const commaCount = (firstLines.match(/,/g) || []).length;
  const semiCount = (firstLines.match(/;/g) || []).length;
  const tabCount = (firstLines.match(/\t/g) || []).length;

  if (semiCount > commaCount && semiCount > tabCount) return ';';
  if (tabCount > commaCount && tabCount > semiCount) return '\t';
  return ',';
}

/**
 * Normalizes any category string into the official 3 BPJS categories:
 * 'Informasi' | 'Permintaan' | 'Pengaduan'
 */
export function cleanCategory(val: any): string {
  if (!val) return 'Informasi';
  const str = String(val).trim();
  const lower = str.toLowerCase();

  // 1. Direct exact matches
  if (lower === 'permintaan') return 'Permintaan';
  if (lower === 'informasi') return 'Informasi';
  if (lower === 'pengaduan') return 'Pengaduan';

  // 2. StartsWith match (e.g. Permintaan Pelayanan, Pengaduan Tarif)
  if (lower.startsWith('permintaan') || lower.startsWith('permohonan')) return 'Permintaan';
  if (lower.startsWith('pengaduan') || lower.startsWith('keluhan') || lower.startsWith('komplain')) return 'Pengaduan';
  if (lower.startsWith('informasi') || lower.startsWith('info')) return 'Informasi';

  // 3. Includes keyword match
  if (lower.includes('minta') || lower.includes('request') || lower.includes('permohonan')) return 'Permintaan';
  if (lower.includes('aduan') || lower.includes('keluh') || lower.includes('komplain') || lower.includes('complaint')) return 'Pengaduan';
  if (lower.includes('info')) return 'Informasi';

  if (str) {
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  return 'Informasi';
}

/**
 * Ensures all tickets in a dataset have strictly unique, non-empty nomorTiket.
 * If raw data has repeated numbers (e.g. date serial numbers or row indexes),
 * appends an index suffix to guarantee uniqueness.
 */
export function ensureUniqueTicketNumbers(tickets: Ticket[]): Ticket[] {
  const seen = new Set<string>();
  const result: Ticket[] = [];
  for (let idx = 0; idx < tickets.length; idx++) {
    const t = tickets[idx];
    let num = String(t.nomorTiket ?? '').trim();
    if (!num) {
      num = `TKT-${new Date().getFullYear()}-${String(result.length + 1).padStart(4, '0')}`;
    }
    const norm = num.toLowerCase();
    if (seen.has(norm)) {
      continue;
    }
    seen.add(norm);
    result.push({ ...t, nomorTiket: num });
  }
  return result;
}

/**
 * Converts 2D array of rows (first row is headers) into structured Ticket list
 */
export async function rowsToTickets(
  rows: any[][],
  sourceName = 'excel',
  onProgress?: (percent: number, stepText: string) => void
): Promise<{ data: Ticket[]; headers: string[]; rawCount: number }> {
  if (!rows || rows.length === 0) {
    return { data: [], headers: [], rawCount: 0 };
  }

  // Smart Header Row Detection: Find the row among first 6 rows that best matches standard keys
  let headerRowIndex = 0;
  let maxMatchedKeys = 0;
  const standardKeySet = new Set([
    'nomorTiket', 'tanggalTiket', 'kategori', 'pokokMasalah', 'topikMasalah',
    'isiKeluhan', 'isiJawaban', 'rating', 'namaPetugas', 'interaksi'
  ]);

  for (let r = 0; r < Math.min(10, rows.length); r++) {
    const candidateHeaders = (rows[r] || []).map((h) => String(h || '').trim());
    const matched = candidateHeaders.map(normalizeColumnKey).filter((k) => standardKeySet.has(k));
    if (matched.length > maxMatchedKeys) {
      maxMatchedKeys = matched.length;
      headerRowIndex = r;
    }
  }

  // If no headers matched and rows.length === 1, treat row 0 as data
  const useHeaderRow = maxMatchedKeys > 0 || rows.length > 1;
  const rawHeaders = useHeaderRow ? (rows[headerRowIndex] || []).map((h) => String(h || '').trim()) : ['Nomor Tiket', 'Tanggal', 'Kategori', 'Pokok Masalah', 'Topik', 'Keluhan', 'Jawaban', 'Rating', 'Petugas', 'Interaksi'];
  const mappedKeys = rawHeaders.map(normalizeColumnKey);

  // Pick the single highest-priority ticket number column index so "No" never overwrites "Nomor Tiket"
  let bestTicketNoColIdx = -1;
  let bestTicketNoPriority = 0;
  rawHeaders.forEach((h, idx) => {
    const prio = getTicketNumberHeaderPriority(h);
    if (prio > bestTicketNoPriority) {
      bestTicketNoPriority = prio;
      bestTicketNoColIdx = idx;
    }
  });

  // Pick the single highest-priority rating column index so unrelated/duplicate columns never overwrite it
  let bestRatingColIdx = -1;
  let bestRatingPriority = 0;
  rawHeaders.forEach((h, idx) => {
    const prio = getRatingHeaderPriority(h);
    if (prio > bestRatingPriority) {
      bestRatingPriority = prio;
      bestRatingColIdx = idx;
    }
  });

  const tickets: Ticket[] = [];
  const startRow = useHeaderRow && maxMatchedKeys > 0 ? headerRowIndex + 1 : 0;

  for (let r = startRow; r < rows.length; r++) {
    if (r % 100 === 0 && rows.length > startRow) {
        onProgress?.(85 + Math.round(((r - startRow) / Math.max(1, rows.length - startRow)) * 10), `Memproses baris ${r}/${rows.length}...`);
        await new Promise(r => setTimeout(r, 0));
    }
    const row = rows[r];
    if (!row || !Array.isArray(row) || row.every((c) => c === '' || c === undefined || c === null)) {
      continue;
    }

    const item: Partial<Ticket> = {
      sampled: false,
    };

    rawHeaders.forEach((_, idx) => {
      const key = mappedKeys[idx];
      const val = row[idx];

      if (key === 'nomorTiket') {
        if (bestTicketNoColIdx === -1 || idx === bestTicketNoColIdx) {
          item.nomorTiket = cleanTicketNumberText(val);
        }
      } else if (key === 'tanggalTiket') {
        item.tanggalTiket = normalizeDate(val);
      } else if (key === 'kategori') {
        item.kategori = cleanCategory(val);
      } else if (key === 'pokokMasalah') {
        item.pokokMasalah = String(val || '').trim();
      } else if (key === 'topikMasalah') {
        item.topikMasalah = String(val || '').trim();
      } else if (key === 'isiKeluhan') {
        item.isiKeluhan = String(val || '').trim();
      } else if (key === 'isiJawaban') {
        item.isiJawaban = String(val || '').trim();
      } else if (key === 'rating') {
        if (bestRatingColIdx === -1 || idx === bestRatingColIdx) {
          item.rating = normalizeRating(val);
        }
      } else if (key === 'namaPetugas') {
        item.namaPetugas = String(val || '').trim();
      } else if (key === 'interaksi') {
        item.interaksi = String(val ?? '').trim();
      }
    });

    if (bestTicketNoColIdx >= 0 && bestTicketNoColIdx < row.length) {
      item.nomorTiket = cleanTicketNumberText(row[bestTicketNoColIdx]);
    }

    if (bestRatingColIdx >= 0 && bestRatingColIdx < row.length) {
      item.rating = normalizeRating(row[bestRatingColIdx]);
    }

    // Fallback positional mapping ONLY when headers could not be matched (headerless sheet)
    if (maxMatchedKeys === 0) {
      if (!item.nomorTiket && row[0] !== undefined) item.nomorTiket = cleanTicketNumberText(row[0]);
      if (!item.tanggalTiket && row[1] !== undefined) item.tanggalTiket = normalizeDate(row[1]);
      if (!item.kategori && row[2] !== undefined) item.kategori = cleanCategory(row[2]);
      if (!item.pokokMasalah && row[3] !== undefined) item.pokokMasalah = String(row[3]).trim();
      if (!item.topikMasalah && row[4] !== undefined) item.topikMasalah = String(row[4]).trim();
      if (!item.isiKeluhan && row[5] !== undefined) item.isiKeluhan = String(row[5]).trim();
      if (!item.isiJawaban && row[6] !== undefined) item.isiJawaban = String(row[6]).trim();
      if (item.rating === undefined && row[7] !== undefined) item.rating = normalizeRating(row[7]);
      if (!item.namaPetugas && row[8] !== undefined) item.namaPetugas = String(row[8]).trim();
      if (item.interaksi === undefined && row[9] !== undefined) item.interaksi = String(row[9] ?? '').trim();
    }

    // Fallback heuristic for text columns
    if (!item.isiKeluhan || !item.isiJawaban) {
      const textCols: string[] = [];
      row.forEach((cell, idx) => {
        const str = String(cell || '').trim();
        const k = mappedKeys[idx];
        if (k === 'interaksi' || k === 'nomorTiket' || k === 'namaPetugas' || k === 'tanggalTiket' || k === 'rating' || k === 'kategori') {
          return;
        }
        if (str.length > 10) {
          textCols.push(str);
        }
      });
      if (!item.isiKeluhan && textCols.length > 0) item.isiKeluhan = textCols[0];
      if (!item.isiJawaban && textCols.length > 1) item.isiJawaban = textCols[1];
    }

    // Fallback for nomor tiket
    if (!item.nomorTiket) {
      const padNum = String(tickets.length + 1).padStart(4, '0');
      item.nomorTiket = `TKT-${new Date().getFullYear()}-${padNum}`;
    }

    tickets.push({
      nomorTiket: String(item.nomorTiket),
      tanggalTiket: item.tanggalTiket || new Date().toISOString().slice(0, 10),
      kategori: cleanCategory(item.kategori || 'Informasi'),
      pokokMasalah: item.pokokMasalah || 'Pelayanan Faskes',
      topikMasalah: item.topikMasalah || 'Layanan Umum',
      isiKeluhan: item.isiKeluhan || 'Pertanyaan/keluhan peserta tercatat dalam baris spreadsheet.',
      isiJawaban: item.isiJawaban || 'Petugas telah memberikan respons penyelesaian kendala peserta.',
      rating: item.rating ?? null,
      namaPetugas: item.namaPetugas || 'Petugas Layanan',
      interaksi: item.interaksi ?? '',
      sampled: false,
    });
  }

  // Absolute fallback: If still 0 tickets, parse every row as raw ticket
  if (tickets.length === 0 && rows.length > 0) {
    for (const row of rows) {
      if (!row || !Array.isArray(row) || row.every(c => c === '' || c == null)) continue;
      const padNum = String(tickets.length + 1).padStart(4, '0');
      tickets.push({
        nomorTiket: cleanTicketNumberText(row[0]) || `TKT-${new Date().getFullYear()}-${padNum}`,
        tanggalTiket: normalizeDate(row[1]),
        kategori: cleanCategory(row[2]),
        pokokMasalah: String(row[3] || 'Pelayanan Faskes').trim(),
        topikMasalah: String(row[4] || 'Layanan Umum').trim(),
        isiKeluhan: String(row[5] || row[0] || 'Keluhan peserta').trim(),
        isiJawaban: String(row[6] || 'Penanganan petugas').trim(),
        rating: normalizeRating(row[7]),
        namaPetugas: String(row[8] || 'Petugas Layanan').trim(),
        interaksi: String(row[9] ?? '').trim(),
        sampled: false,
      });
    }
  }

  return {
    data: ensureUniqueTicketNumbers(tickets),
    headers: rawHeaders,
    rawCount: Math.max(0, rows.length - startRow),
  };
}

/**
 * Converts array of key-value objects (e.g. from JSON web service or Apps Script) into structured Ticket list
 */
export function objectsToTickets(
  items: Record<string, any>[]
): { data: Ticket[]; headers: string[]; rawCount: number } {
  if (!items || !Array.isArray(items) || items.length === 0) {
    return { data: [], headers: [], rawCount: 0 };
  }

  const headerSet = new Set<string>();
  items.forEach((item) => {
    if (item && typeof item === 'object') {
      Object.keys(item).forEach((k) => headerSet.add(k));
    }
  });
  const rawHeaders = Array.from(headerSet);

  const tickets: Ticket[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;

    const mapped: Record<string, any> = {};
    let bestTicketNoKey: string | null = null;
    let bestTicketNoPrio = 0;
    let bestRatingKey: string | null = null;
    let bestRatingPrio = 0;
    for (const [k, v] of Object.entries(item)) {
      const normKey = normalizeColumnKey(k);
      if (normKey === 'nomorTiket') {
        const tPrio = getTicketNumberHeaderPriority(k);
        if (tPrio >= bestTicketNoPrio) {
          bestTicketNoPrio = tPrio;
          bestTicketNoKey = k;
          mapped.nomorTiket = v;
        }
      } else {
        mapped[normKey] = v;
      }
      const prio = getRatingHeaderPriority(k);
      if (prio > bestRatingPrio) {
        bestRatingPrio = prio;
        bestRatingKey = k;
      }
    }

    const rawTicketNoVal = bestTicketNoKey ? item[bestTicketNoKey] : (mapped.nomorTiket ?? item.id ?? item.no);
    const nomorTiket =
      cleanTicketNumberText(rawTicketNoVal) ||
      `TKT-${new Date().getFullYear()}-${String(tickets.length + 1).padStart(4, '0')}`;
    const isiKeluhan = String(
      mapped.isiKeluhan || item.keluhan || item.pertanyaan || item.pesan || item.uraian || ''
    ).trim();
    const isiJawaban = String(
      mapped.isiJawaban || item.jawaban || item.respons || item.solusi || item.tanggapan || ''
    ).trim();
    const namaPetugas = String(
      mapped.namaPetugas || item.petugas || item.agent || item.cs || 'Petugas Layanan'
    ).trim();
    const kategori = cleanCategory(mapped.kategori || item.jenis || '');

    const rawRatingVal = bestRatingKey ? item[bestRatingKey] : (mapped.rating ?? item.rating ?? item.skor);
    const interaksi = String(
      mapped.interaksi ?? item.interaksi ?? item.interkasi ?? item.kanal ?? item.channel ?? ''
    ).trim();

    tickets.push({
      nomorTiket,
      tanggalTiket: normalizeDate(mapped.tanggalTiket || item.tanggal || item.tgl),
      kategori,
      pokokMasalah: String(mapped.pokokMasalah || item.masalah || 'Pelayanan Faskes').trim(),
      topikMasalah: String(mapped.topikMasalah || item.topik || 'Layanan Umum').trim(),
      isiKeluhan: isiKeluhan || 'Pertanyaan/keluhan peserta tercatat dalam webservice.',
      isiJawaban: isiJawaban || 'Petugas telah memberikan respons penyelesaian kendala peserta.',
      rating: normalizeRating(rawRatingVal),
      namaPetugas: namaPetugas || 'Petugas Layanan',
      interaksi,
      sampled: false,
    });
  }

  return {
    data: ensureUniqueTicketNumbers(tickets),
    headers: rawHeaders,
    rawCount: items.length,
  };
}

/**
 * Parses Google Visualization (GViz) JSON responses (e.g., google.visualization.Query.setResponse)
 */
export async function parseGVizResponse(text: string): Promise<{ data: Ticket[]; headers: string[]; rawCount: number }> {
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) {
      return { data: [], headers: [], rawCount: 0 };
    }
    const jsonStr = text.slice(start, end + 1);
    const parsed = JSON.parse(jsonStr);
    const table = parsed?.table;
    if (!table) return { data: [], headers: [], rawCount: 0 };

    const cols = (table.cols || []).map((c: any) => c?.label || c?.id || '');
    const rows: any[][] = [cols];
    for (const r of table.rows || []) {
      const rowCells = (r?.c || []).map((cell: any) =>
        cell?.f !== undefined && cell?.f !== null && cell?.f !== ''
          ? String(cell.f)
          : cell?.v !== undefined && cell?.v !== null
            ? String(cell.v)
            : ''
      );
      rows.push(rowCells);
    }
    return await rowsToTickets(rows, 'gviz');
  } catch (e) {
    console.warn('GViz parse error:', e);
    return { data: [], headers: [], rawCount: 0 };
  }
}

/**
 * Robust, universal parser that handles:
 * - JSON responses from Google Apps Script Web Apps / Web Services
 * - Google Visualization API responses (tqx=out:json)
 * - CSV with quotes, escaped quotes, newlines, and auto-detected delimiter
 * - SheetJS XLSX/CSV fallbacks
 */
export async function parseCSV(csvText: string): Promise<{ data: Ticket[]; headers: string[]; rawCount: number }> {
  if (!csvText || typeof csvText !== 'string' || !csvText.trim()) {
    return { data: [], headers: [], rawCount: 0 };
  }

  const trimmed = csvText.trim();

  // 1. Check for Google Visualization JSON format
  if (trimmed.includes('google.visualization') || trimmed.startsWith('/*O_o*/')) {
    const gvizRes = await parseGVizResponse(trimmed);
    if (gvizRes.data.length > 0) {
      return gvizRes;
    }
  }

  // 2. Check for JSON format (Common for Google Apps Script Web App Webservice / REST APIs)
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsedJson = JSON.parse(trimmed);

      // 2a. Direct array of objects: [{ nomorTiket: '...', ... }]
      if (Array.isArray(parsedJson) && parsedJson.length > 0) {
        if (typeof parsedJson[0] === 'object' && !Array.isArray(parsedJson[0])) {
          const res = objectsToTickets(parsedJson);
          if (res.data.length > 0) return res;
        } else if (Array.isArray(parsedJson[0])) {
          // 2D Array: [['Nomor Tiket', ...], ['T-01', ...]]
          const res = await rowsToTickets(parsedJson, 'json-2d');
          if (res.data.length > 0) return res;
        }
      }

      // 2b. Object wrapper: { data: [...] } or { records: [...] } or { tickets: [...] }
      if (parsedJson && typeof parsedJson === 'object') {
        const potentialArrays = [
          parsedJson.data,
          parsedJson.records,
          parsedJson.tickets,
          parsedJson.rows,
          parsedJson.values,
          parsedJson.result,
          parsedJson.items,
        ];

        for (const arr of potentialArrays) {
          if (Array.isArray(arr) && arr.length > 0) {
            if (typeof arr[0] === 'object' && !Array.isArray(arr[0])) {
              const res = objectsToTickets(arr);
              if (res.data.length > 0) return res;
            } else if (Array.isArray(arr[0])) {
              const res = await rowsToTickets(arr, 'json-wrapper-2d');
              if (res.data.length > 0) return res;
            }
          }
        }
      }
    } catch {
      // Not valid JSON, continue with CSV parsing
    }
  }

  // 3. Ultra-fast native CSV parser
  try {
    const delimiter = detectDelimiter(trimmed);
    const rows: string[][] = [];
    let currentRow: string[] = [];
    let currentCell = '';
    let insideQuotes = false;
    const len = trimmed.length;

    for (let i = 0; i < len; i++) {
      const char = trimmed[i];
      const nextChar = trimmed[i + 1];

      if (char === '"' && (insideQuotes || currentCell.trim() === '')) {
        if (insideQuotes && nextChar === '"') {
          currentCell += '"';
          i++; // skip next quote
        } else {
          if (!insideQuotes) currentCell = '';
          insideQuotes = !insideQuotes;
        }
      } else if (char === delimiter && !insideQuotes) {
        currentRow.push(currentCell.trim());
        currentCell = '';
      } else if ((char === '\r' || char === '\n') && !insideQuotes) {
        if (char === '\r' && nextChar === '\n') {
          i++; // skip \n
        }
        currentRow.push(currentCell.trim());
        currentCell = '';
        if (currentRow.length > 0 && currentRow.some((c) => c !== '')) {
          rows.push(currentRow);
        }
        currentRow = [];
      } else {
        currentCell += char;
      }
    }

    if (currentCell || currentRow.length > 0) {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c !== '')) {
        rows.push(currentRow);
      }
    }

    let fastResult: { data: Ticket[]; headers: string[]; rawCount: number } | null = null;
    if (rows.length >= 2) {
      fastResult = await rowsToTickets(rows, 'fast-csv');
    }

    // 4. Also run SheetJS (XLSX) with raw: true so CSV text like "123.10" or "123,40" keeps trailing zeros intact
    let xlsxResult: { data: Ticket[]; headers: string[]; rawCount: number } | null = null;
    try {
      const workbook = XLSX.read(trimmed, { type: 'string', raw: true });
      const sheetName = workbook.SheetNames[0];
      if (sheetName) {
        const sheet = workbook.Sheets[sheetName];
        const sheetRows: any[][] = sheetToRowsPreservingText(sheet, { blankrows: false });
        if (sheetRows && sheetRows.length >= 2) {
          xlsxResult = await rowsToTickets(sheetRows, 'xlsx-csv');
        }
      }
    } catch (xlsxErr) {
      console.warn('XLSX.read CSV error:', xlsxErr);
    }

    // Prefer pure raw-text fast-csv parser whenever it captured >= rows so ticket strings are never coerced
    const fastCount = fastResult?.data?.length || 0;
    const xlsxCount = xlsxResult?.data?.length || 0;
    const fastCols = fastResult?.headers?.length || 0;
    const xlsxCols = xlsxResult?.headers?.length || 0;

    if (fastCount > 0 && fastResult && (fastCount >= xlsxCount || fastCols > xlsxCols)) {
      return fastResult;
    }
    if (xlsxCount > 0 && xlsxResult) {
      return xlsxResult;
    }
  } catch (err) {
    console.warn('CSV parsing exception, attempting SheetJS fallback:', err);
    try {
      const workbook = XLSX.read(trimmed, { type: 'string', raw: true });
      const sheetName = workbook.SheetNames[0];
      if (sheetName) {
        const sheet = workbook.Sheets[sheetName];
        const sheetRows: any[][] = sheetToRowsPreservingText(sheet, { blankrows: false });
        if (sheetRows && sheetRows.length >= 2) {
          return await rowsToTickets(sheetRows, 'xlsx-fallback');
        }
      }
    } catch {}
  }

  return { data: [], headers: [], rawCount: 0 };
}

/**
 * Parses an Excel file (.xlsx, .xls) directly from the browser using SheetJS
 */
export async function parseExcelFile(
  file: File,
  onProgress?: (percent: number, stepText: string) => void
): Promise<{ data: Ticket[]; headers: string[]; rawCount: number }> {
  onProgress?.(15, 'Membaca berkas binary Excel...');

  const arrayBuffer = await file.arrayBuffer();
  onProgress?.(35, 'Mengekstrak lembar kerja (Worksheet)...');

  // Small delay so React UI can paint progress smoothly
  await new Promise((r) => setTimeout(r, 60));

  if (file.name.toLowerCase().endsWith('.csv')) {
    const text = new TextDecoder('utf-8').decode(arrayBuffer).replace(/^\uFEFF/, '');
    const csvResult = await parseCSV(text);
    onProgress?.(100, `Berhasil memproses ${csvResult.data.length} tiket.`);
    return csvResult;
  }

  const workbook = XLSX.read(arrayBuffer, {
    type: 'array',
    cellDates: false,
    cellNF: true,
    cellText: true,
  });

  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new Error('Berkas Excel tidak memiliki sheet/lembar kerja yang valid.');
  }

  // Pick the sheet with the most recognized standard columns/rows
  const standardKeySet = new Set([
    'nomorTiket', 'tanggalTiket', 'kategori', 'pokokMasalah', 'topikMasalah',
    'isiKeluhan', 'isiJawaban', 'rating', 'namaPetugas', 'interaksi'
  ]);
  let chosenSheetName = workbook.SheetNames[0];
  let bestScore = -1;

  for (const sName of workbook.SheetNames) {
    const sObj = workbook.Sheets[sName];
    const sRows: any[][] = sheetToRowsPreservingText(sObj, { blankrows: false });
    if (!sRows || sRows.length < 2) continue;
    let maxMatched = 0;
    for (let r = 0; r < Math.min(6, sRows.length); r++) {
      const matched = (sRows[r] || [])
        .map((h) => normalizeColumnKey(String(h || '').trim()))
        .filter((k) => standardKeySet.has(k)).length;
      if (matched > maxMatched) maxMatched = matched;
    }
    const score = maxMatched * 1000 + sRows.length;
    if (score > bestScore) {
      bestScore = score;
      chosenSheetName = sName;
    }
  }

  onProgress?.(60, `Membaca lembar kerja "${chosenSheetName}"...`);
  await new Promise((r) => setTimeout(r, 60));

  const sheet = workbook.Sheets[chosenSheetName];
  const rows: any[][] = sheetToRowsPreservingText(sheet, { blankrows: false });

  if (
    rows.length >= 2 &&
    rows.every((r) => Array.isArray(r) && r.length <= 1) &&
    rows.slice(0, 3).some((r) => /[;\t]/.test(String(r?.[0] || '')))
  ) {
    const text = new TextDecoder('utf-8').decode(arrayBuffer).replace(/^\uFEFF/, '');
    const csvResult = await parseCSV(text);
    if (csvResult.data.length > 0) {
      onProgress?.(100, `Berhasil memproses ${csvResult.data.length} tiket.`);
      return csvResult;
    }
  }

  onProgress?.(85, 'Memetakan 10 kolom standar & menstandarisasi data tiket...');
  await new Promise((r) => setTimeout(r, 60));

  const result = await rowsToTickets(rows, file.name, (p, t) => onProgress?.(p, t));

  onProgress?.(100, `Berhasil memproses ${result.data.length} tiket.`);
  return result;
}

/**
 * Generates sample Google Sheet / Excel CSV text for template download
 */
export function generateSampleGoogleSheetCSV(): string {
  return [
    'nomor tiket,tanggal tiket,kategori,pokok masalah,topik masalah,isi keluhan,isi jawaban,rating,nama petugas,interaksi',
    'TKT-2025-0001,2025-01-10,Informasi,Pelayanan Faskes,Syarat Pendaftaran Faskes Tingkat Pertama,Peserta menanyakan persyaratan pendaftaran fasilitas kesehatan tingkat pertama bagi peserta baru mandiri.,Petugas menjelaskan berkas persyaratan meliputi KTP dan KK serta memilih faskes terdekat melalui aplikasi Mobile JKN.,5,DINDA MUTIA HIDAYATI,Mobile JKN',
    'TKT-2025-0002,2025-01-11,Permintaan,Perubahan Data,Penambahan Anggota Keluarga Bayi Baru Lahir,Peserta mengajukan permohonan pendaftaran bayi baru lahir untuk dimasukkan ke dalam kartu keluarga BPJS Kesehatan.,Petugas memverifikasi surat keterangan lahir dan NIK ibu kandung serta memproses penambahan anggota keluarga.,5,WIDURI PUTRI NINGSIH,WhatsApp',
    'TKT-2025-0003,2025-01-12,Pengaduan,Antrean Faskes,Kendala Antrean Poli Spesialis di Rumah Sakit,Peserta mengeluhkan waktu tunggu antrean poli spesialis penyakit dalam yang melebihi 3 jam tanpa kejelasan.,Petugas segera berkoordinasi dengan petugas BPJS Satu di RS terkait untuk percepatan pemanggilan antrean peserta.,4,PUTRI VADIA DHAMAYANTI,Telepon',
    'TKT-2025-0004,2025-01-13,Informasi,Iuran & Pembayaran,Tata Cara Pembayaran Autodebet Bank,Peserta menanyakan cara mengaktifkan autodebet pembayaran iuran BPJS Kesehatan melalui Bank Mandiri.,Petugas memberikan panduan langkah pendaftaran autodebet melalui menu Mobile JKN dan mesin ATM.,5,DINDA MUTIA HIDAYATI,Live Chat',
    'TKT-2025-0005,2025-01-14,Permintaan,Administrasi Kepesertaan,Perubahan Fasilitas Kesehatan Tingkat Pertama,Peserta mengajukan permohonan pindah Faskes Tingkat Pertama karena telah berpindah domisili tempat tinggal.,Petugas memvalidasi data kepesertaan dan memproses perubahan FKTP yang mulai berlaku per tanggal 1 bulan berikutnya.,5,WIDURI PUTRI NINGSIH,WhatsApp',
    'TKT-2025-0006,2025-01-15,Pengaduan,Klaim & Biaya,Tagihan Iur Biaya Tambahan Obat di Rumah Sakit,Peserta rawat inap mengeluhkan diminta membeli obat di luar rumah sakit padahal masuk dalam plafon JKN.,Petugas melakukan konfirmasi ke instalasi farmasi rumah sakit dan memastikan obat dijamin penuh tanpa iur biaya.,4,PUTRI VADIA DHAMAYANTI,Email',
  ].join('\n');
}
