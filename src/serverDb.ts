import fs from 'fs';
import path from 'path';
import { formatJakartaTime, isRebuttalDeadlinePassedJakarta } from './utils/dateUtils';
import {
  User,
  Indicator,
  Ticket,
  SamplingEvaluation,
  CalibrationRecord,
  GoogleSheetConfig,
  DriveServerMetadata,
} from './types';
import { INITIAL_USERS, INITIAL_INDICATORS } from './data/mockData';
import {
  deduplicateEvaluationsByTicketNumber,
  deduplicateTicketsPrioritizingSampled,
} from './utils/ticketDedupeUtils';

export interface ServerDatabase {
  version: number;
  lastUpdated: string;
  users: User[];
  indicators: Indicator[];
  tickets: Ticket[];
  evaluations: SamplingEvaluation[];
  calibrations: CalibrationRecord[];
  sheetConfig: GoogleSheetConfig;
  deletedEvaluationIds?: string[];
  firestoreWriteQuotaDate?: string;
  driveServer?: DriveServerMetadata | null;
}

const DB_DIR = (() => {
  try {
    const testDir = path.resolve(process.cwd(), 'data');
    if (!fs.existsSync(testDir)) {
      fs.mkdirSync(testDir, { recursive: true });
    }
    const testFile = path.join(testDir, '.test_write');
    fs.writeFileSync(testFile, 'test');
    fs.unlinkSync(testFile);
    return testDir;
  } catch {
    const tmpDir = '/tmp/senada_db_data';
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    return tmpDir;
  }
})();
const DB_FILE = path.join(DB_DIR, 'senada_db.json');
const DB_TMP = path.join(DB_DIR, 'senada_db.tmp.json');

// In-memory cache
let memoryDb: ServerDatabase | null = null;

function ensureDbDirectory() {
  if (!fs.existsSync(DB_DIR)) {
    fs.mkdirSync(DB_DIR, { recursive: true });
  }
}

export function loadServerDb(): ServerDatabase {
  if (memoryDb) {
    return memoryDb;
  }

  ensureDbDirectory();

  if (fs.existsSync(DB_FILE)) {
    try {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const rawTickets = Array.isArray(parsed.tickets) ? parsed.tickets : [];
        const rawEvals = Array.isArray(parsed.evaluations) ? parsed.evaluations : [];
        const deletedSet = new Set<string>(
          Array.isArray(parsed.deletedEvaluationIds) ? parsed.deletedEvaluationIds : []
        );
        const evalDedupe = deduplicateEvaluationsByTicketNumber(rawEvals, deletedSet);
        const ticketDedupe = deduplicateTicketsPrioritizingSampled(
          rawTickets,
          evalDedupe.evaluations,
          deletedSet
        );
        const reconciledTickets = ensureSampledTicketsFromEvaluations(
          ticketDedupe.tickets,
          evalDedupe.evaluations,
          deletedSet
        );
        const baseCfg = parsed.sheetConfig || {
          url: null,
          autoSync: false,
          totalSyncedRows: 0,
          status: 'idle',
        };
        memoryDb = {
          version: typeof parsed.version === 'number' ? parsed.version : 1,
          lastUpdated: parsed.lastUpdated || formatJakartaTime(new Date()),
          users: Array.isArray(parsed.users) && parsed.users.length > 0 ? parsed.users : INITIAL_USERS,
          indicators: Array.isArray(parsed.indicators) && parsed.indicators.length > 0 ? parsed.indicators : INITIAL_INDICATORS,
          tickets: reconciledTickets,
          evaluations: evalDedupe.evaluations,
          calibrations: Array.isArray(parsed.calibrations) ? parsed.calibrations : [],
          sheetConfig: {
            ...baseCfg,
            url: baseCfg.url ?? null,
            totalSyncedRows: reconciledTickets.length,
            totalEvaluations: evalDedupe.evaluations.length,
            totalCalibrations: Array.isArray(parsed.calibrations) ? parsed.calibrations.length : 0,
          },
          deletedEvaluationIds: Array.isArray(parsed.deletedEvaluationIds)
            ? Array.from(deletedSet)
            : [],
          ...(typeof parsed.firestoreWriteQuotaDate === 'string' && parsed.firestoreWriteQuotaDate
            ? { firestoreWriteQuotaDate: parsed.firestoreWriteQuotaDate }
            : {}),
          ...(parsed.driveServer && typeof parsed.driveServer === 'object'
            ? { driveServer: parsed.driveServer }
            : {}),
        };
        if (
          ticketDedupe.removedCount > 0 ||
          evalDedupe.removedCount > 0 ||
          reconciledTickets.length !== ticketDedupe.tickets.length
        ) {
          saveServerDb(memoryDb);
        }
        return memoryDb;
      }
    } catch (err) {
      console.error('[ServerDB] Error parsing existing db file, will reinitialize safely:', err);
    }
  }

  // Initialize fresh database
  memoryDb = {
    version: 1,
    lastUpdated: formatJakartaTime(new Date()),
    users: [...INITIAL_USERS],
    indicators: [...INITIAL_INDICATORS],
    tickets: [],
    evaluations: [],
    calibrations: [],
    sheetConfig: {
      url: null,
      autoSync: false,
      totalSyncedRows: 0,
      status: 'idle',
    },
  };

  saveServerDb(memoryDb);
  return memoryDb;
}

export function saveServerDb(db: ServerDatabase): void {
  ensureDbDirectory();
  db.version = (db.version || 0) + 1;
  db.lastUpdated = formatJakartaTime(new Date());
  memoryDb = db;

  try {
    const jsonStr = JSON.stringify(db, null, 2);
    fs.writeFileSync(DB_TMP, jsonStr, 'utf8');
    fs.renameSync(DB_TMP, DB_FILE);
  } catch (err) {
    console.error('[ServerDB] Error writing db file:', err);
  }
}

export function ensureSampledTicketsFromEvaluations(
  tickets: Ticket[],
  evaluations: SamplingEvaluation[],
  deletedIds?: Set<string>
): Ticket[] {
  const normKey = (no: unknown) => String(no ?? '').trim().toLowerCase();
  const seen = new Set<string>();
  const result = tickets.map((t) => {
    const k = normKey(t.nomorTiket);
    if (k) seen.add(k);
    return t;
  });

  for (const ev of evaluations) {
    if (!ev?.id) continue;
    if (deletedIds && deletedIds.has(ev.id)) continue;
    const rawNo = String(ev.nomorTiket || ev.ticket?.nomorTiket || '').trim();
    const k = normKey(rawNo);
    if (!k || seen.has(k)) continue;
    if (ev.ticket && typeof ev.ticket === 'object') {
      seen.add(k);
      result.push({
        ...ev.ticket,
        nomorTiket: rawNo || String(ev.ticket.nomorTiket || '').trim(),
        sampled: true,
        samplingId: ev.id,
      });
    }
  }
  return result;
}

export function getServerDb(): ServerDatabase {
  return loadServerDb();
}

/**
 * Synchronize tickets with server database based on user requirements:
 * 1. 'use_data': Replace unsampled data with new data, preserve sampled/calibrated data
 * 2. 'append_data': Append new data without duplicating (by nomorTiket + tanggalTiket)
 */
export function syncTicketsInDb(
  incomingTickets: Ticket[],
  mode: 'use_data' | 'append_data' = 'use_data',
  sheetUrl?: string
): { tickets: Ticket[]; addedCount: number; totalCount: number; message: string } {
  const db = loadServerDb();
  const normKey = (no: unknown) => String(no ?? '').trim().toLowerCase();

  // Create set of tickets that have already been sampled
  const sampledSet = new Set<string>();
  const evalMap = new Map<string, string>();
  db.evaluations.forEach((e) => {
    const num = normKey(e.nomorTiket);
    if (num) {
      sampledSet.add(num);
      evalMap.set(num, e.id);
    }
  });

  const sanitizeRating = (val: unknown): number | null => {
    if (val === undefined || val === null || val === '') return null;
    const num = typeof val === 'number' ? val : Number(String(val).replace(',', '.').trim());
    if (Number.isNaN(num) || num < 1 || num > 5) return null;
    return Math.round(num * 10) / 10;
  };

  // Deduplicate existing tickets strictly by normalized nomorTiket (prefer sampled record)
  const existingSampledTickets: Ticket[] = [];
  const existingTicketMap = new Map<string, Ticket>();
  const dedupedExisting: Ticket[] = [];

  db.tickets.forEach((t) => {
    const key = normKey(t.nomorTiket);
    if (!key) return;
    const isSampled = Boolean(t.sampled) || sampledSet.has(key);
    const normalizedTicket: Ticket = {
      ...t,
      nomorTiket: String(t.nomorTiket ?? '').trim(),
      rating: sanitizeRating(t.rating),
      sampled: isSampled,
      samplingId: t.samplingId || (isSampled ? evalMap.get(key) : undefined),
    };
    const prev = existingTicketMap.get(key);
    if (!prev) {
      existingTicketMap.set(key, normalizedTicket);
      dedupedExisting.push(normalizedTicket);
    } else if (!prev.sampled && normalizedTicket.sampled) {
      existingTicketMap.set(key, normalizedTicket);
      const idx = dedupedExisting.findIndex((x) => normKey(x.nomorTiket) === key);
      if (idx !== -1) dedupedExisting[idx] = normalizedTicket;
    }
  });

  dedupedExisting.forEach((t) => {
    if (t.sampled) existingSampledTickets.push(t);
  });

  let finalTickets: Ticket[] = [];
  let addedCount = 0;

  if (mode === 'append_data') {
    // Mode Tambah/Sinkron Ulang: Add only genuinely new nomorTiket, never duplicate existing nomorTiket
    finalTickets = [...dedupedExisting];
    for (const inc of incomingTickets) {
      const key = normKey(inc.nomorTiket);
      if (!key) continue;
      if (!existingTicketMap.has(key)) {
        const isSampled = sampledSet.has(key);
        const ticketToAdd: Ticket = {
          ...inc,
          nomorTiket: String(inc.nomorTiket ?? '').trim(),
          rating: sanitizeRating(inc.rating),
          sampled: isSampled,
          samplingId: isSampled ? evalMap.get(key) : undefined,
        };
        finalTickets.push(ticketToAdd);
        existingTicketMap.set(key, ticketToAdd);
        addedCount++;
      } else {
        const index = finalTickets.findIndex((t) => normKey(t.nomorTiket) === key);
        if (index !== -1) {
          const existing = finalTickets[index];
          const isSampled = Boolean(existing.sampled) || sampledSet.has(key);
          finalTickets[index] = {
            ...existing,
            ...(existing.interaksi === undefined && inc.interaksi ? { interaksi: inc.interaksi } : {}),
            sampled: isSampled,
            samplingId: existing.samplingId || (isSampled ? evalMap.get(key) : undefined),
          };
        }
      }
    }
  } else {
    // Mode Gunakan Data: Replace unsampled tickets with new data, keep all sampled tickets verbatim, deduplicate by nomorTiket
    const sampledTicketNumberMap = new Map<string, Ticket>();
    existingSampledTickets.forEach((t) => {
      sampledTicketNumberMap.set(normKey(t.nomorTiket), t);
    });

    const incomingMap = new Map<string, Ticket>();
    for (const inc of incomingTickets) {
      const key = normKey(inc.nomorTiket);
      if (!key || incomingMap.has(key)) continue;
      const existingSampled = sampledTicketNumberMap.get(key);
      const isSampled = sampledSet.has(key) || Boolean(existingSampled);

      const processedTicket: Ticket = existingSampled
        ? {
            ...existingSampled,
            ...(existingSampled.interaksi === undefined && inc.interaksi ? { interaksi: inc.interaksi } : {}),
            sampled: true,
            samplingId: existingSampled.samplingId || evalMap.get(key),
          }
        : {
            ...inc,
            nomorTiket: String(inc.nomorTiket ?? '').trim(),
            rating: sanitizeRating(inc.rating),
            sampled: isSampled,
            samplingId: isSampled ? evalMap.get(key) : undefined,
          };

      incomingMap.set(key, processedTicket);
    }

    // Merge: All incoming tickets + any sampled tickets not present in incoming
    finalTickets = Array.from(incomingMap.values());
    for (const sTicket of existingSampledTickets) {
      const key = normKey(sTicket.nomorTiket);
      if (!incomingMap.has(key)) {
        finalTickets.unshift(sTicket);
      }
    }
    addedCount = finalTickets.length;
  }

  // Update sheetConfig
  db.tickets = finalTickets;
  db.sheetConfig = {
    ...db.sheetConfig,
    url: sheetUrl || db.sheetConfig.url || null,
    totalSyncedRows: finalTickets.length,
    lastSyncedAt: formatJakartaTime(new Date()),
    status: 'success',
    syncRevision: Date.now(),
  };

  saveServerDb(db);

  return {
    tickets: db.tickets,
    addedCount,
    totalCount: db.tickets.length,
    message:
      mode === 'append_data'
        ? `Berhasil menambah ${addedCount} data baru tanpa duplikasi. Total tiket tersimpan: ${finalTickets.length}.`
        : `Berhasil menyimpan ${finalTickets.length} data baru ke server (data sampled & kalibrasi tetap terjaga).`,
  };
}

/**
 * Delete previously synchronized unsampled spreadsheet tickets & clear sheet link from server DB,
 * while always preserving all already-sampled tickets, evaluations, and calibrations.
 */
export function clearSyncedTicketsInDb(
  _scope: 'unsampled_only' | 'all_synced' = 'unsampled_only'
): { deletedCount: number; remainingCount: number; db: ServerDatabase; message: string } {
  const db = loadServerDb();
  const previousCount = db.tickets.length;
  const normKey = (no: unknown) => String(no ?? '').trim().toLowerCase();

  const evalByNo = new Map<string, SamplingEvaluation>();
  for (const e of db.evaluations) {
    const k = normKey(e.nomorTiket || e.ticket?.nomorTiket);
    if (k && !evalByNo.has(k)) {
      evalByNo.set(k, e);
    }
  }

  const keptUnsorted = db.tickets
    .filter((t) => {
      const k = normKey(t.nomorTiket);
      return Boolean(t.sampled) || (k !== '' && evalByNo.has(k));
    })
    .map((t) => {
      const k = normKey(t.nomorTiket);
      const matchedEval = k ? evalByNo.get(k) : undefined;
      return matchedEval
        ? { ...t, sampled: true, samplingId: t.samplingId || matchedEval.id }
        : t;
    });

  const deletedSet = new Set<string>(db.deletedEvaluationIds || []);
  const remaining = ensureSampledTicketsFromEvaluations(
    keptUnsorted,
    db.evaluations,
    deletedSet
  );
  const deletedCount = Math.max(0, previousCount - remaining.length);
  db.tickets = remaining;

  const dates = remaining.map((t) => t.tanggalTiket).filter(Boolean).sort();
  const minDate = dates[0] || '';
  const maxDate = dates[dates.length - 1] || '';
  const dateRange =
    minDate && maxDate ? (minDate === maxDate ? minDate : `${minDate} s.d. ${maxDate}`) : undefined;

  db.sheetConfig = {
    url: null,
    autoSync: false,
    totalSyncedRows: remaining.length,
    totalEvaluations: db.evaluations.length,
    totalCalibrations: db.calibrations.length,
    ...(dateRange ? { dateRange } : {}),
    status: 'cleared',
    syncRevision: Date.now(),
  };

  saveServerDb(db);
  return {
    deletedCount,
    remainingCount: remaining.length,
    db,
    message:
      remaining.length === 0
        ? `Berhasil menghapus ${deletedCount} data tiket sinkronisasi dan mereset tautan spreadsheet.`
        : `Tautan spreadsheet & ${deletedCount} tiket belum disampling berhasil dihapus (${remaining.length} data yang sudah disampling tetap dipertahankan).`,
  };
}

/**
 * Save sampling evaluation and update ticket in server DB
 */
export function saveEvaluationInDb(evaluation: SamplingEvaluation): ServerDatabase {
  const db = loadServerDb();

  // Upsert evaluation
  const idx = db.evaluations.findIndex((e) => e.id === evaluation.id);
  if (idx >= 0) {
    db.evaluations[idx] = evaluation;
  } else {
    db.evaluations.unshift(evaluation);
  }

  // Mark ticket as sampled
  db.tickets = db.tickets.map((t) => {
    if (String(t.nomorTiket).trim() === String(evaluation.nomorTiket).trim()) {
      return { ...t, sampled: true, samplingId: evaluation.id };
    }
    return t;
  });

  saveServerDb(db);
  return db;
}

/**
 * Save calibration record and update evaluation in server DB
 */
export function saveCalibrationInDb(calibration: CalibrationRecord): ServerDatabase {
  const db = loadServerDb();

  // Upsert calibration
  const idx = db.calibrations.findIndex((c) => c.id === calibration.id);
  if (idx >= 0) {
    db.calibrations[idx] = calibration;
  } else {
    db.calibrations.unshift(calibration);
  }

  // Update evaluation as calibrated
  db.evaluations = db.evaluations.map((e) => {
    if (e.id === calibration.samplingEvaluationId) {
      return {
        ...e,
        isCalibrated: true,
        calibrationId: calibration.id,
        calibratedBy: {
          id: calibration.calibratorId,
          name: calibration.calibratorName,
          role: calibration.calibratorRole,
          tanggal: calibration.tanggalKalibrasi,
          nilaiKalibrasi: calibration.nilaiKalibrasi,
          kesesuaian: calibration.persentaseKesesuaian,
        },
      };
    }
    return e;
  });

  saveServerDb(db);
  return db;
}

/**
 * Update evaluation status (e.g. Petugas sanggahan / penerimaan, QA rebuttal decision)
 */
export function updateEvaluationInDb(
  evaluationId: string,
  updates: Partial<SamplingEvaluation>
): ServerDatabase {
  const db = loadServerDb();
  db.evaluations = db.evaluations.map((e) => {
    if (e.id === evaluationId) {
      return { ...e, ...updates };
    }
    return e;
  });

  // If status or scores changed, also check if calibrated
  if (updates.ticket) {
    db.tickets = db.tickets.map((t) => {
      if (t.nomorTiket === updates.nomorTiket) {
        return { ...t, ...updates.ticket };
      }
      return t;
    });
  }

  saveServerDb(db);
  return db;
}

/**
 * Delete evaluations by period and reset ticket sampled status
 */
export function deleteEvaluationsByPeriodInDb(period: string): {
  count: number;
  db: ServerDatabase;
  message: string;
} {
  const db = loadServerDb();
  let toDelete: SamplingEvaluation[] = [];

  if (period === 'all') {
    toDelete = [...db.evaluations];
  } else {
    toDelete = db.evaluations.filter(
      (e) => e.tanggalSampling && e.tanggalSampling.startsWith(period)
    );
  }

  if (toDelete.length === 0) {
    return { count: 0, db, message: 'Tidak ada data evaluasi pada periode tersebut.' };
  }

  const deleteIds = new Set(toDelete.map((e) => e.id));
  const deleteTicketNumbers = new Set(toDelete.map((e) => String(e.nomorTiket).trim()));

  db.evaluations = db.evaluations.filter((e) => !deleteIds.has(e.id));
  db.calibrations = db.calibrations.filter(
    (c) => !deleteIds.has(c.samplingEvaluationId)
  );

  db.tickets = db.tickets.map((t) => {
    if (deleteTicketNumbers.has(String(t.nomorTiket).trim())) {
      return { ...t, sampled: false, samplingId: undefined };
    }
    return t;
  });

  const mergedDeleted = new Set([
    ...(Array.isArray(db.deletedEvaluationIds) ? db.deletedEvaluationIds : []),
    ...Array.from(deleteIds),
  ]);
  db.deletedEvaluationIds = Array.from(mergedDeleted).slice(-300);

  saveServerDb(db);
  return {
    count: toDelete.length,
    db,
    message: `Berhasil menghapus ${toDelete.length} data evaluasi untuk periode ${period === 'all' ? 'Semua' : period}.`,
  };
}

/**
 * Reset a single sampling evaluation so the ticket returns to unsampled state across all users.
 * Enforces restrictions: cannot reset if calibrated, rebuttal window has ended, or final rebuttal decision exists.
 */
export function resetEvaluationInDb(evaluationId: string): {
  success: boolean;
  db: ServerDatabase;
  message: string;
} {
  const db = loadServerDb();
  const target = db.evaluations.find((e) => e.id === evaluationId);

  if (!target) {
    return {
      success: false,
      db,
      message: 'Data hasil sampling tidak ditemukan atau sudah direset sebelumnya.',
    };
  }

  const normalizedTicketNo = String(target.nomorTiket || '').trim().toLowerCase();
  const isCalibrated =
    Boolean(target.isCalibrated) ||
    Boolean(target.calibrationId) ||
    Boolean(target.calibratedBy) ||
    db.calibrations.some(
      (c) =>
        c.samplingEvaluationId === target.id ||
        (normalizedTicketNo !== '' && String(c.nomorTiket || '').trim().toLowerCase() === normalizedTicketNo)
    );

  if (isCalibrated) {
    return {
      success: false,
      db,
      message: `Tiket ${target.nomorTiket} sudah dikalibrasi sehingga tidak dapat direset.`,
    };
  }

  const deadlineRef = target.rebuttalBaseDate || target.tanggalSampling;
  const deadlinePassed = isRebuttalDeadlinePassedJakarta(deadlineRef);
  const isRebuttalFinishedOrDecided =
    target.status === 'KEPUTUSAN_AKHIR' ||
    Boolean(target.keputusanAkhir) ||
    target.status === 'SELESAI_DITERIMA' ||
    deadlinePassed;

  if (isRebuttalFinishedOrDecided) {
    return {
      success: false,
      db,
      message: `Tiket ${target.nomorTiket} sudah selesai masa sanggah atau sudah memiliki nilai akhir sehingga tidak dapat direset.`,
    };
  }

  db.evaluations = db.evaluations.filter((e) => e.id !== target.id);

  let matchedTicket = false;
  db.tickets = db.tickets.map((t) => {
    const tNo = String(t.nomorTiket || '').trim().toLowerCase();
    if (t.samplingId === target.id || (normalizedTicketNo !== '' && tNo === normalizedTicketNo)) {
      matchedTicket = true;
      const { samplingId: _removed, ...rest } = t;
      return { ...rest, sampled: false };
    }
    return t;
  });

  if (!matchedTicket && target.ticket) {
    const { samplingId: _removed, ...restTicket } = target.ticket;
    db.tickets.unshift({ ...restTicket, sampled: false });
  }

  const mergedDeleted = new Set([
    ...(Array.isArray(db.deletedEvaluationIds) ? db.deletedEvaluationIds : []),
    target.id,
  ]);
  db.deletedEvaluationIds = Array.from(mergedDeleted).slice(-300);

  db.sheetConfig = {
    ...db.sheetConfig,
    totalSyncedRows: db.tickets.length,
    totalEvaluations: db.evaluations.length,
    totalCalibrations: db.calibrations.length,
    syncRevision: Date.now(),
  };

  saveServerDb(db);
  return {
    success: true,
    db,
    message: `Hasil sampling tiket ${target.nomorTiket} berhasil direset dan tiket kembali berstatus belum sampling untuk semua user.`,
  };
}

/**
 * Indicators management in server DB
 */
export function updateIndicatorsInDb(indicators: Indicator[]): ServerDatabase {
  const db = loadServerDb();
  if (Array.isArray(indicators) && indicators.length > 0) {
    db.indicators = indicators;
    saveServerDb(db);
  }
  return db;
}

export function resetIndicatorsInDb(): ServerDatabase {
  const db = loadServerDb();
  db.indicators = [...INITIAL_INDICATORS];
  saveServerDb(db);
  return db;
}

/**
 * Users management in server DB
 */
export function updateUsersInDb(users: User[]): ServerDatabase {
  const db = loadServerDb();
  db.users = users;
  saveServerDb(db);
  return db;
}

export function mergeLocalStateInDb(payload: {
  evaluations?: SamplingEvaluation[];
  calibrations?: CalibrationRecord[];
  deletedEvaluationIds?: string[];
}): { db: ServerDatabase; mergedEvaluations: number; mergedCalibrations: number } {
  const db = loadServerDb();
  const deletedSet = new Set([
    ...(Array.isArray(db.deletedEvaluationIds) ? db.deletedEvaluationIds : []),
    ...(Array.isArray(payload?.deletedEvaluationIds)
      ? payload.deletedEvaluationIds.map((id) => String(id || '').trim()).filter(Boolean)
      : []),
  ]);
  db.deletedEvaluationIds = Array.from(deletedSet).slice(-300);

  const statusRank: Record<string, number> = {
    MENUNGGU_REVIEW_PETUGAS: 1,
    PROSES_SANGGAHAN: 2,
    SELESAI_DITERIMA: 3,
    KEPUTUSAN_AKHIR: 4,
  };

  const pickBetterEval = (a: SamplingEvaluation, b: SamplingEvaluation): SamplingEvaluation => {
    const scoreA =
      (statusRank[a.status] || 0) * 100 +
      (a.isCalibrated ? 50 : 0) +
      (a.history?.length || 0);
    const scoreB =
      (statusRank[b.status] || 0) * 100 +
      (b.isCalibrated ? 50 : 0) +
      (b.history?.length || 0);
    return scoreB >= scoreA ? b : a;
  };

  const evalById = new Map<string, SamplingEvaluation>();
  for (const ev of db.evaluations) {
    if (!ev?.id || deletedSet.has(ev.id)) continue;
    evalById.set(ev.id, ev);
  }

  let mergedEvaluations = 0;
  if (Array.isArray(payload?.evaluations)) {
    for (const inc of payload.evaluations) {
      if (!inc?.id || deletedSet.has(inc.id)) continue;
      const existing = evalById.get(inc.id);
      if (!existing) {
        evalById.set(inc.id, inc);
        mergedEvaluations++;
      } else {
        const chosen = pickBetterEval(existing, inc);
        if (chosen !== existing) {
          evalById.set(inc.id, chosen);
          mergedEvaluations++;
        }
      }
    }
  }

  // Deduplicate evaluations by normalized nomorTiket (keeping the most progressed one)
  const evalByTicketNo = new Map<string, SamplingEvaluation>();
  for (const ev of evalById.values()) {
    const normNo = String(ev.nomorTiket || ev.ticket?.nomorTiket || '').trim().toLowerCase();
    if (!normNo) {
      evalByTicketNo.set(`__id_${ev.id}`, ev);
      continue;
    }
    const prev = evalByTicketNo.get(normNo);
    evalByTicketNo.set(normNo, prev ? pickBetterEval(prev, ev) : ev);
  }
  db.evaluations = Array.from(evalByTicketNo.values());

  const calById = new Map<string, CalibrationRecord>();
  for (const cal of db.calibrations) {
    if (cal?.id && !deletedSet.has(cal.samplingEvaluationId)) {
      calById.set(cal.id, cal);
    }
  }
  let mergedCalibrations = 0;
  if (Array.isArray(payload?.calibrations)) {
    for (const cal of payload.calibrations) {
      if (!cal?.id || deletedSet.has(cal.samplingEvaluationId)) continue;
      if (!calById.has(cal.id)) {
        calById.set(cal.id, cal);
        mergedCalibrations++;
      }
    }
  }
  db.calibrations = Array.from(calById.values());

  // Reconcile & deduplicate tickets prioritizing sampled records
  const ticketDedupe = deduplicateTicketsPrioritizingSampled(db.tickets, db.evaluations, deletedSet);
  db.tickets = ticketDedupe.tickets;

  db.sheetConfig = {
    ...db.sheetConfig,
    totalSyncedRows: db.tickets.length,
    totalEvaluations: db.evaluations.length,
    totalCalibrations: db.calibrations.length,
    syncRevision: Date.now(),
  };

  saveServerDb(db);
  return { db, mergedEvaluations, mergedCalibrations };
}

/**
 * Checks existing tickets and evaluations for duplicate nomorTiket and removes duplicates,
 * prioritizing sampled records.
 */
export function deduplicateTicketsInDb(): {
  db: ServerDatabase;
  removedCount: number;
  keptSampledCount: number;
  totalCount: number;
} {
  const db = loadServerDb();
  const deletedSet = new Set<string>(db.deletedEvaluationIds || []);
  const evalDedupe = deduplicateEvaluationsByTicketNumber(db.evaluations, deletedSet);
  const ticketDedupe = deduplicateTicketsPrioritizingSampled(
    db.tickets,
    evalDedupe.evaluations,
    deletedSet
  );

  if (evalDedupe.removedCount > 0 || ticketDedupe.changed || ticketDedupe.removedCount > 0) {
    db.evaluations = evalDedupe.evaluations;
    db.tickets = ticketDedupe.tickets;
    db.sheetConfig = {
      ...db.sheetConfig,
      totalSyncedRows: db.tickets.length,
      totalEvaluations: db.evaluations.length,
      totalCalibrations: db.calibrations.length,
      syncRevision: Date.now(),
    };
    saveServerDb(db);
  }

  return {
    db,
    removedCount: ticketDedupe.removedCount,
    keptSampledCount: ticketDedupe.keptSampledCount,
    totalCount: db.tickets.length,
  };
}

/**
 * Reset all data to empty state
 */
export function clearAllDataInDb(): ServerDatabase {
  const db = loadServerDb();
  db.tickets = [];
  db.evaluations = [];
  db.calibrations = [];
  db.sheetConfig = {
    url: null,
    autoSync: false,
    totalSyncedRows: 0,
    status: 'idle',
  };
  saveServerDb(db);
  return db;
}

/**
 * Persist or clear today's Pacific write quota lock date across all clients
 */
export function setFirestoreWriteQuotaDateInDb(dateStr: string | null): ServerDatabase {
  const db = loadServerDb();
  const nextVal = dateStr && typeof dateStr === 'string' ? dateStr.trim() : '';
  if (nextVal) {
    if (db.firestoreWriteQuotaDate === nextVal) {
      return db;
    }
    db.firestoreWriteQuotaDate = nextVal;
  } else {
    if (!db.firestoreWriteQuotaDate) {
      return db;
    }
    delete db.firestoreWriteQuotaDate;
  }
  saveServerDb(db);
  return db;
}

export function setDriveServerMetadataInDb(
  metadata: DriveServerMetadata | null
): ServerDatabase {
  const db = loadServerDb();
  if (metadata && metadata.folderId) {
    const nextVersion = (db.version || 0) + 1;
    db.driveServer = {
      ...metadata,
      syncedServerVersion:
        typeof metadata.syncedServerVersion === 'number'
          ? metadata.syncedServerVersion
          : nextVersion,
    };
  } else {
    delete db.driveServer;
  }
  saveServerDb(db);
  return db;
}
