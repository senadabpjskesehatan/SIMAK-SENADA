import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef, ReactNode } from 'react';
import {
  User,
  UserRole,
  Indicator,
  Ticket,
  SamplingEvaluation,
  FilterState,
  SamplingFilterState,
  GoogleSheetConfig,
  IndicatorScore,
  SanggahanData,
  KeputusanAkhirData,
  CalibrationRecord,
  CalibrationFilterState,
  IndicatorNilaiOption,
  IndicatorNilaiKey,
  AuditLog,
} from '../types';
import {
  INITIAL_USERS,
  INITIAL_INDICATORS,
  INITIAL_TICKETS,
  INITIAL_EVALUATIONS,
  INITIAL_CALIBRATIONS,
  DEFAULT_NILAI_OPTIONS,
  getOptionPercentage,
} from '../data/mockData';
import {
  parseCSV,
  parseExcelFile,
  generateSampleGoogleSheetCSV,
  cleanCategory,
  cleanTicketNumberText,
  detectDelimiter,
  normalizeRating,
  sheetToRowsPreservingText,
} from '../utils/csvParser';
import {
  deduplicateEvaluationsByTicketNumber,
  deduplicateTicketsPrioritizingSampled,
  normalizeTicketNumberKey,
} from '../utils/ticketDedupeUtils';
import * as XLSX from 'xlsx';
import {
  collection,
  getDocs,
  getDocsFromServer,
  getDoc,
  getDocFromServer,
  setDoc,
  deleteDoc,
  doc,
  onSnapshot,
  writeBatch,
  disableNetwork,
  enableNetwork,
} from 'firebase/firestore';
import {
  db,
  testFirestoreConnection,
  OperationType,
  buildFirestoreErrorInfo,
} from '../firebaseConfig';
import {
  formatJakartaTime,
  isRebuttalDeadlinePassedJakarta,
  parseSamplingDateTimeToMs,
  sortEvaluationsBySamplingDateDesc,
} from '../utils/dateUtils';
import { buildAgentTeamMap, formatTeamLabel, isAgentInTeam } from '../utils/teamUtils';

const cleanFirestoreData = (obj: any): any => {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map(cleanFirestoreData);
  }
  const cleaned: any = {};
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val !== undefined) {
      cleaned[key] = cleanFirestoreData(val);
    }
  }
  return cleaned;
};

// Quota detection & graceful fallback to local storage + server database (data/senada_db.json)
const getPacificDateStr = (): string => {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
};

const QUOTA_DATE_KEY = 'senada_firestore_write_quota_date_v1';
const LOCAL_EVAL_UPSERTS_KEY = 'senada_local_eval_upserts_v1';
const LOCAL_EVAL_DELETES_KEY = 'senada_local_eval_deletes_v1';
const LOCAL_CAL_UPSERTS_KEY = 'senada_local_cal_upserts_v1';

const isPersistedQuotaExceededToday = (): boolean => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(QUOTA_DATE_KEY) === getPacificDateStr();
  } catch {
    return false;
  }
};

let firestoreQuotaExceededGlobal = isPersistedQuotaExceededToday();
let serverReportedQuotaDate = '';
let hasReportedQuotaToServerToday = false;
const quotaListeners = new Set<(exceeded: boolean) => void>();

const reportQuotaDateToServer = (dateStr: string | null) => {
  try {
    if (typeof fetch === 'undefined') return;
    if (dateStr) {
      if (hasReportedQuotaToServerToday && serverReportedQuotaDate === dateStr) return;
      hasReportedQuotaToServerToday = true;
      serverReportedQuotaDate = dateStr;
    } else {
      hasReportedQuotaToServerToday = false;
      serverReportedQuotaDate = '';
    }
    fetch('/api/data/quota-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: dateStr }),
    }).catch(() => {});
  } catch {
    // ignore network errors in static/offline hosting
  }
};

export const notifyQuotaExceeded = (exceeded = true, syncToServer = true) => {
  const todayPacific = getPacificDateStr();
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (exceeded) {
        window.localStorage.setItem(QUOTA_DATE_KEY, todayPacific);
      } else {
        window.localStorage.removeItem(QUOTA_DATE_KEY);
      }
    }
  } catch {
    // ignore storage errors
  }
  if (exceeded) {
    if (syncToServer) {
      disableNetwork(db).catch(() => {});
      reportQuotaDateToServer(todayPacific);
    }
  } else {
    enableNetwork(db).catch(() => {});
    if (syncToServer) {
      reportQuotaDateToServer(null);
    }
  }
  if (firestoreQuotaExceededGlobal !== exceeded) {
    firestoreQuotaExceededGlobal = exceeded;
    quotaListeners.forEach((l) => l(exceeded));
  }
};

export const isQuotaError = (err: any): boolean => {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    err?.code === 'resource-exhausted' ||
    msg.includes('Quota limit exceeded') ||
    msg.includes('Quota exceeded') ||
    msg.includes('Free daily write units') ||
    msg.includes('Free daily read units') ||
    msg.includes('WRITE_TIMEOUT_BACKOFF')
  );
};

const runFirestoreWriteWithTimeout = async <T,>(op: Promise<T>, timeoutMs = 6000): Promise<T> => {
  return await Promise.race([
    op,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('WRITE_TIMEOUT_BACKOFF')), timeoutMs)
    ),
  ]);
};

const readLocalJson = <T,>(key: string, fallback: T): T => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const writeLocalJson = (key: string, value: unknown): void => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
};

const recordLocalEvalUpsert = (ev: SamplingEvaluation) => {
  if (!ev?.id) return;
  const upserts = readLocalJson<Record<string, SamplingEvaluation>>(LOCAL_EVAL_UPSERTS_KEY, {});
  upserts[ev.id] = ev;
  writeLocalJson(LOCAL_EVAL_UPSERTS_KEY, upserts);
  const deletes = readLocalJson<string[]>(LOCAL_EVAL_DELETES_KEY, []);
  if (deletes.includes(ev.id)) {
    writeLocalJson(LOCAL_EVAL_DELETES_KEY, deletes.filter((id) => id !== ev.id));
  }
};

const recordLocalEvalUpsertsBatch = (evalList: SamplingEvaluation[]) => {
  if (!evalList || evalList.length === 0) return;
  const upserts = readLocalJson<Record<string, SamplingEvaluation>>(LOCAL_EVAL_UPSERTS_KEY, {});
  const newIds = new Set<string>();
  for (const ev of evalList) {
    if (!ev?.id) continue;
    upserts[ev.id] = ev;
    newIds.add(ev.id);
  }
  writeLocalJson(LOCAL_EVAL_UPSERTS_KEY, upserts);
  const deletes = readLocalJson<string[]>(LOCAL_EVAL_DELETES_KEY, []);
  if (deletes.some((id) => newIds.has(id))) {
    writeLocalJson(LOCAL_EVAL_DELETES_KEY, deletes.filter((id) => !newIds.has(id)));
  }
};

const clearLocalEvalUpsertsBatch = (evalIds: string[]) => {
  if (!evalIds || evalIds.length === 0) return;
  const upserts = readLocalJson<Record<string, SamplingEvaluation>>(LOCAL_EVAL_UPSERTS_KEY, {});
  let changed = false;
  for (const id of evalIds) {
    if (upserts[id]) {
      delete upserts[id];
      changed = true;
    }
  }
  if (changed) {
    writeLocalJson(LOCAL_EVAL_UPSERTS_KEY, upserts);
  }
};

const recordLocalEvalDelete = (evalId: string) => {
  if (!evalId) return;
  const upserts = readLocalJson<Record<string, SamplingEvaluation>>(LOCAL_EVAL_UPSERTS_KEY, {});
  if (upserts[evalId]) {
    delete upserts[evalId];
    writeLocalJson(LOCAL_EVAL_UPSERTS_KEY, upserts);
  }
  const deletes = readLocalJson<string[]>(LOCAL_EVAL_DELETES_KEY, []);
  if (!deletes.includes(evalId)) {
    writeLocalJson(LOCAL_EVAL_DELETES_KEY, [...deletes, evalId]);
  }
};

const recordLocalCalUpsert = (cal: CalibrationRecord) => {
  if (!cal?.id) return;
  const upserts = readLocalJson<Record<string, CalibrationRecord>>(LOCAL_CAL_UPSERTS_KEY, {});
  upserts[cal.id] = cal;
  writeLocalJson(LOCAL_CAL_UPSERTS_KEY, upserts);
};

const pickMoreProgressedEvaluation = (a: SamplingEvaluation, b: SamplingEvaluation): SamplingEvaluation => {
  const rank: Record<string, number> = {
    MENUNGGU_REVIEW_PETUGAS: 1,
    PROSES_SANGGAHAN: 2,
    SELESAI_DITERIMA: 3,
    KEPUTUSAN_AKHIR: 4,
  };
  const scoreA = (rank[a.status] || 0) * 100 + (a.isCalibrated ? 50 : 0) + (a.history?.length || 0);
  const scoreB = (rank[b.status] || 0) * 100 + (b.isCalibrated ? 50 : 0) + (b.history?.length || 0);
  return scoreB >= scoreA ? b : a;
};

const mergeEvaluationsWithLocal = (
  incomingList: SamplingEvaluation[],
  currentLocalList: SamplingEvaluation[] = [],
  includeCurrentLocalWhenQuotaExceeded = firestoreQuotaExceededGlobal
): SamplingEvaluation[] => {
  const localUpserts = readLocalJson<Record<string, SamplingEvaluation>>(LOCAL_EVAL_UPSERTS_KEY, {});
  const localDeletes = new Set(readLocalJson<string[]>(LOCAL_EVAL_DELETES_KEY, []));

  const byId = new Map<string, SamplingEvaluation>();
  for (const ev of incomingList) {
    if (!ev?.id || localDeletes.has(ev.id)) continue;
    byId.set(ev.id, ev);
  }

  if (includeCurrentLocalWhenQuotaExceeded) {
    for (const ev of currentLocalList) {
      if (!ev?.id || localDeletes.has(ev.id)) continue;
      const existing = byId.get(ev.id);
      byId.set(ev.id, existing ? pickMoreProgressedEvaluation(existing, ev) : ev);
    }
  }

  for (const ev of Object.values(localUpserts)) {
    if (!ev?.id || localDeletes.has(ev.id)) continue;
    const existing = byId.get(ev.id);
    byId.set(ev.id, existing ? pickMoreProgressedEvaluation(existing, ev) : ev);
  }

  const byTicketNo = new Map<string, SamplingEvaluation>();
  for (const ev of byId.values()) {
    const normNo = String(ev.nomorTiket || ev.ticket?.nomorTiket || '').trim().toLowerCase();
    if (!normNo) {
      byTicketNo.set(`__id_${ev.id}`, ev);
      continue;
    }
    const prev = byTicketNo.get(normNo);
    byTicketNo.set(normNo, prev ? pickMoreProgressedEvaluation(prev, ev) : ev);
  }
  return sortEvaluationsBySamplingDateDesc(Array.from(byTicketNo.values()));
};

const mergeCalibrationsWithLocal = (
  incomingList: CalibrationRecord[],
  currentLocalList: CalibrationRecord[] = [],
  includeCurrentLocalWhenQuotaExceeded = firestoreQuotaExceededGlobal
): CalibrationRecord[] => {
  const localUpserts = readLocalJson<Record<string, CalibrationRecord>>(LOCAL_CAL_UPSERTS_KEY, {});
  const localDeletes = new Set(readLocalJson<string[]>(LOCAL_EVAL_DELETES_KEY, []));

  const byId = new Map<string, CalibrationRecord>();
  for (const cal of incomingList) {
    if (!cal?.id || localDeletes.has(cal.samplingEvaluationId)) continue;
    byId.set(cal.id, cal);
  }
  if (includeCurrentLocalWhenQuotaExceeded) {
    for (const cal of currentLocalList) {
      if (!cal?.id || localDeletes.has(cal.samplingEvaluationId)) continue;
      if (!byId.has(cal.id)) byId.set(cal.id, cal);
    }
  }
  for (const cal of Object.values(localUpserts)) {
    if (!cal?.id || localDeletes.has(cal.samplingEvaluationId)) continue;
    byId.set(cal.id, cal);
  }
  const merged = Array.from(byId.values());
  merged.sort((a, b) => (b.tanggalKalibrasi || '').localeCompare(a.tanggalKalibrasi || ''));
  return merged;
};

const reconcileTicketsWithEvaluations = (
  ticketList: Ticket[],
  evalList: SamplingEvaluation[],
  clearMissingSampled = false
): Ticket[] => {
  const localDeletes = new Set(readLocalJson<string[]>(LOCAL_EVAL_DELETES_KEY, []));
  const res = deduplicateTicketsPrioritizingSampled(
    ticketList,
    evalList,
    localDeletes,
    clearMissingSampled
  );
  return res.changed ? res.tickets : ticketList;
};

const handleFirestoreError = (
  error: unknown,
  operationType: OperationType | string,
  path: string | null
) => {
  if (isQuotaError(error)) {
    notifyQuotaExceeded(true);
    return;
  }
  const op = Object.values(OperationType).includes(operationType as OperationType)
    ? (operationType as OperationType)
    : OperationType.WRITE;
  const errInfo = buildFirestoreErrorInfo(error, op, path);
  console.error('Firestore Error:', JSON.stringify(errInfo));
};

const safeSetDoc = async (
  docRef: any,
  data: any,
  options?: any
): Promise<{ success: boolean; error?: string; quotaExceeded?: boolean }> => {
  if (firestoreQuotaExceededGlobal) {
    return {
      success: false,
      quotaExceeded: true,
      error: 'Kuota harian Firestore tercapai — data disimpan secara lokal & server.',
    };
  }
  try {
    const cleaned = cleanFirestoreData(data);
    if (options !== undefined) {
      await runFirestoreWriteWithTimeout(setDoc(docRef, cleaned, options));
    } else {
      await runFirestoreWriteWithTimeout(setDoc(docRef, cleaned));
    }
    return { success: true };
  } catch (err: any) {
    if (isQuotaError(err)) {
      notifyQuotaExceeded(true);
      return {
        success: false,
        quotaExceeded: true,
        error: err?.message || 'Kuota harian Firestore tercapai.',
      };
    }
    handleFirestoreError(err, OperationType.WRITE, docRef?.path || null);
    return {
      success: false,
      error: err?.message || 'Gagal menulis dokumen ke Firebase Firestore.',
    };
  }
};

const safeDeleteDoc = async (
  docRef: any,
  pathLabel?: string
): Promise<{ success: boolean; quotaExceeded?: boolean; error?: string }> => {
  if (firestoreQuotaExceededGlobal) {
    return {
      success: false,
      quotaExceeded: true,
      error: 'Kuota harian Firestore tercapai — penghapusan disimpan di lokal & server.',
    };
  }
  try {
    await runFirestoreWriteWithTimeout(deleteDoc(docRef));
    return { success: true };
  } catch (err: any) {
    if (isQuotaError(err)) {
      notifyQuotaExceeded(true);
      return {
        success: false,
        quotaExceeded: true,
        error: err?.message || 'Kuota harian Firestore tercapai.',
      };
    }
    handleFirestoreError(err, OperationType.DELETE, pathLabel || docRef?.path || null);
    return {
      success: false,
      error: err?.message || 'Gagal menghapus dokumen di Firebase Firestore.',
    };
  }
};

export const toSafeDocId = (rawId: string): string => {
  if (!rawId) return `DOC-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
  return String(rawId).trim().replace(/[\/\\]/g, '_').replace(/\s+/g, '_');
};

const batchSetDocs = async (
  items: { path: string; id: string; data: any }[],
  merge = false
): Promise<{ success: boolean; quotaExceeded?: boolean }> => {
  if (!items || items.length === 0) return { success: true };
  if (firestoreQuotaExceededGlobal) return { success: false, quotaExceeded: true };
  const CHUNK_SIZE = 350;
  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    if (firestoreQuotaExceededGlobal) return { success: false, quotaExceeded: true };
    const chunk = items.slice(i, i + CHUNK_SIZE);
    try {
      const batch = writeBatch(db);
      for (const item of chunk) {
        const safeId = toSafeDocId(item.id);
        const ref = doc(db, item.path, safeId);
        if (merge) {
          batch.set(ref, cleanFirestoreData(item.data), { merge: true });
        } else {
          batch.set(ref, cleanFirestoreData(item.data));
        }
      }
      await runFirestoreWriteWithTimeout(batch.commit(), 8000);
    } catch (err: any) {
      if (isQuotaError(err)) {
        notifyQuotaExceeded(true);
        return { success: false, quotaExceeded: true };
      }
      handleFirestoreError(err, OperationType.WRITE, `${items[0]?.path || 'general'} chunk`);
      for (const item of chunk) {
        if (firestoreQuotaExceededGlobal) return { success: false, quotaExceeded: true };
        const safeId = toSafeDocId(item.id);
        const singleRes = await safeSetDoc(
          doc(db, item.path, safeId),
          item.data,
          merge ? { merge: true } : undefined
        );
        if (singleRes.quotaExceeded) return { success: false, quotaExceeded: true };
      }
    }
  }
  return { success: true };
};

const FIRESTORE_SAFE_DOC_BYTES = 500_000;
const FIRESTORE_CHUNK_MAX_ITEMS = 250;

const estimateJsonBytes = (obj: unknown): number => {
  try {
    return new TextEncoder().encode(JSON.stringify(obj)).length;
  } catch {
    return JSON.stringify(obj).length * 2;
  }
};

const splitTicketsIntoSafeChunks = (ticketsList: Ticket[]): Ticket[][] => {
  const chunks: Ticket[][] = [];
  let currentChunk: Ticket[] = [];
  let currentBytes = 256;

  for (const ticket of ticketsList) {
    const cleaned = cleanFirestoreData(ticket);
    const ticketBytes = estimateJsonBytes(cleaned) + 16;
    if (
      currentChunk.length > 0 &&
      (currentChunk.length >= FIRESTORE_CHUNK_MAX_ITEMS ||
        currentBytes + ticketBytes > FIRESTORE_SAFE_DOC_BYTES)
    ) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentBytes = 256;
    }
    currentChunk.push(cleaned);
    currentBytes += ticketBytes;
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }
  return chunks;
};

const saveTicketsToFirestore = async (
  ticketsList: Ticket[],
  updatedAt: string,
  syncRevision: number
): Promise<{ success: boolean; error?: string; quotaExceeded?: boolean }> => {
  if (firestoreQuotaExceededGlobal) {
    return {
      success: false,
      quotaExceeded: true,
      error: 'Kuota harian Firestore tercapai — data tiket disimpan di lokal & server.',
    };
  }

  const cleanedTickets = cleanFirestoreData(ticketsList) as Ticket[];

  if (cleanedTickets.length === 0) {
    return await safeSetDoc(doc(db, 'tickets_data', 'current'), {
      tickets: [],
      chunked: false,
      chunkCount: 0,
      totalCount: 0,
      cleared: true,
      syncRevision,
      updatedAt,
    });
  }

  const inlinePayload = {
    tickets: cleanedTickets,
    chunked: false,
    chunkCount: 0,
    totalCount: cleanedTickets.length,
    cleared: false,
    syncRevision,
    updatedAt,
  };

  if (estimateJsonBytes(inlinePayload) <= FIRESTORE_SAFE_DOC_BYTES) {
    return await safeSetDoc(doc(db, 'tickets_data', 'current'), inlinePayload);
  }

  // Large dataset (> 500 KB): store in deterministic chunks first, then update manifest
  const chunks = splitTicketsIntoSafeChunks(cleanedTickets);
  const batchId = `B-${syncRevision}-${Math.random().toString(36).slice(2, 7)}`;

  try {
    const BATCH_DOC_LIMIT = 8;
    for (let i = 0; i < chunks.length; i += BATCH_DOC_LIMIT) {
      if (firestoreQuotaExceededGlobal) {
        return {
          success: false,
          quotaExceeded: true,
          error: 'Kuota harian Firestore tercapai.',
        };
      }
      const slice = chunks.slice(i, i + BATCH_DOC_LIMIT);
      const batch = writeBatch(db);
      slice.forEach((chunkTickets, offset) => {
        const chunkIndex = i + offset;
        const chunkRef = doc(db, 'ticket_chunks', `${batchId}_chunk_${chunkIndex}`);
        batch.set(chunkRef, {
          batchId,
          index: chunkIndex,
          tickets: chunkTickets,
          updatedAt,
        });
      });
      await runFirestoreWriteWithTimeout(batch.commit(), 8000);
    }

    if (firestoreQuotaExceededGlobal) {
      return {
        success: false,
        quotaExceeded: true,
        error: 'Kuota harian Firestore tercapai.',
      };
    }

    const manifestRes = await safeSetDoc(doc(db, 'tickets_data', 'current'), {
      tickets: [],
      chunked: true,
      chunkBatchId: batchId,
      chunkCount: chunks.length,
      totalCount: cleanedTickets.length,
      cleared: false,
      syncRevision,
      updatedAt,
    });

    if (manifestRes.success && !firestoreQuotaExceededGlobal) {
      // Background cleanup of older chunk batches
      (async () => {
        try {
          if (firestoreQuotaExceededGlobal) return;
          const snap = await getDocs(collection(db, 'ticket_chunks'));
          const staleRefs = snap.docs.filter((d) => d.data()?.batchId !== batchId).map((d) => d.ref);
          for (let j = 0; j < staleRefs.length; j += 300) {
            if (firestoreQuotaExceededGlobal) break;
            const delBatch = writeBatch(db);
            staleRefs.slice(j, j + 300).forEach((ref) => delBatch.delete(ref));
            await runFirestoreWriteWithTimeout(delBatch.commit(), 8000);
          }
        } catch (cleanupErr: any) {
          if (isQuotaError(cleanupErr)) {
            notifyQuotaExceeded(true);
          }
        }
      })();
    }

    return manifestRes;
  } catch (err: any) {
    if (isQuotaError(err)) {
      notifyQuotaExceeded(true);
      return {
        success: false,
        quotaExceeded: true,
        error: err?.message || 'Kuota harian Firestore tercapai.',
      };
    }
    handleFirestoreError(err, OperationType.WRITE, 'ticket_chunks');
    return {
      success: false,
      error: err?.message || 'Gagal menyimpan potongan data tiket ke Firebase Firestore.',
    };
  }
};

/**
 * Non-destructive compatibility normalizer for already-synced Ticket records.
 * Preserves all existing synced values verbatim across app version / logic updates
 * without re-running parser normalization (like cleanCategory) on stored data.
 */
export const normalizeSyncedTicketForRead = (t: Ticket): Ticket => {
  if (!t || typeof t !== 'object') return t;
  const rawCategory = t.kategori;
  const preservedCategory =
    rawCategory !== undefined && rawCategory !== null && String(rawCategory).trim() !== ''
      ? String(rawCategory)
      : 'Informasi';

  return {
    ...t,
    nomorTiket: t.nomorTiket !== undefined && t.nomorTiket !== null ? String(t.nomorTiket) : '',
    kategori: preservedCategory,
    interaksi: t.interaksi !== undefined && t.interaksi !== null ? String(t.interaksi) : '',
    rating: normalizeRating(t.rating),
  };
};

/**
 * Non-destructive compatibility normalizer for already-synced SamplingEvaluation records.
 * Backfills derived display helpers (such as sampledAtMs) purely in memory without mutating synced fields.
 */
export const normalizeSyncedEvaluationForRead = (ev: SamplingEvaluation): SamplingEvaluation => {
  if (!ev || typeof ev !== 'object') return ev;
  const normalizedTicket = ev.ticket ? normalizeSyncedTicketForRead(ev.ticket) : ev.ticket;
  const idEpochMatch = typeof ev.id === 'string' ? ev.id.match(/^SMP-(\d{13})(?:$|[-_])/) : null;
  const idEpochMs = idEpochMatch ? Number(idEpochMatch[1]) : 0;
  const derivedMs =
    typeof ev.sampledAtMs === 'number' && Number.isFinite(ev.sampledAtMs) && ev.sampledAtMs > 0
      ? ev.sampledAtMs
      : Number.isFinite(idEpochMs) && idEpochMs > 0
      ? idEpochMs
      : parseSamplingDateTimeToMs(ev.sampledAt || ev.history?.[0]?.timestamp || ev.tanggalSampling);

  return {
    ...ev,
    nomorTiket: ev.nomorTiket !== undefined && ev.nomorTiket !== null ? String(ev.nomorTiket) : '',
    ticket: normalizedTicket,
    ...(derivedMs > 0 ? { sampledAtMs: derivedMs } : {}),
  };
};

/**
 * Non-destructive compatibility normalizer for already-synced CalibrationRecord items.
 */
export const normalizeSyncedCalibrationForRead = (cal: CalibrationRecord): CalibrationRecord => {
  if (!cal || typeof cal !== 'object') return cal;
  return {
    ...cal,
    nomorTiket: cal.nomorTiket !== undefined && cal.nomorTiket !== null ? String(cal.nomorTiket) : '',
    ticket: cal.ticket ? normalizeSyncedTicketForRead(cal.ticket) : cal.ticket,
  };
};

const loadTicketsFromFirestoreData = async (
  data: any,
  preferServer = false
): Promise<Ticket[] | null> => {
  if (!data || typeof data !== 'object') return null;

  if (data.cleared === true) {
    return [];
  }

  if (data.chunked === true && data.chunkBatchId && Number(data.chunkCount) > 0) {
    const chunkCount = Number(data.chunkCount);
    const chunkIndices = Array.from({ length: chunkCount }, (_, i) => i);
    const chunkResults = await Promise.all(
      chunkIndices.map(async (idx) => {
        const chunkRef = doc(db, 'ticket_chunks', `${data.chunkBatchId}_chunk_${idx}`);
        const snap = preferServer
          ? await getDocFromServer(chunkRef).catch(() => getDoc(chunkRef))
          : await getDoc(chunkRef).then(async (s) => (s.exists() ? s : getDocFromServer(chunkRef)));
        return snap.exists() && Array.isArray(snap.data()?.tickets)
          ? (snap.data().tickets as Ticket[])
          : [];
      })
    );
    return chunkResults.flat().map(normalizeSyncedTicketForRead);
  }

  if (Array.isArray(data.tickets)) {
    return data.tickets.map(normalizeSyncedTicketForRead);
  }

  return null;
};


interface AppContextType {
  currentUser: User | null;
  setCurrentUser: (user: User | null) => void;
  login: (usernameOrNip: string, password: string) => { success: boolean; message?: string };
  logout: (customMessage?: string) => void;
  switchRole: (role: User['role']) => void;
  sessionExpiresAt: number | null;
  sessionExpiredMessage: string | null;
  clearSessionExpiredMessage: () => void;
  users: User[];
  changePassword: (oldPass: string, newPass: string) => { success: boolean; message: string };

  // Indicators management
  indicators: Indicator[];
  addIndicator: (indicator: Omit<Indicator, 'id'>) => Promise<{ success: boolean; error?: string }> | void;
  updateIndicator: (id: string, updated: Partial<Indicator>) => Promise<{ success: boolean; error?: string }> | void;
  updateMultipleIndicators: (updates: { id: string; bobot?: number; nama?: string; deskripsi?: string; nomorSOP?: number; pilihanNilai?: IndicatorNilaiOption[] }[]) => Promise<{ success: boolean; error?: string }>;
  updateAllIndicatorsNilaiPercentages: (percentages: Record<IndicatorNilaiKey, number>, targetIndicatorIds?: string[]) => Promise<{ success: boolean; error?: string }>;
  applyStandardSopWeights: () => Promise<{ success: boolean; error?: string }>;
  deleteIndicator: (id: string) => Promise<{ success: boolean; error?: string }> | void;
  resetIndicators: () => Promise<{ success: boolean; error?: string }>;
  totalIndicatorWeight: number;

  // Tickets & Sheet Sync
  tickets: Ticket[];
  sheetConfig: GoogleSheetConfig;
  isHydratingRemoteSync: boolean;
  syncGoogleSheet: (
    customUrl?: string,
    mode?: 'use_data' | 'append_data',
    onProgress?: (percent: number, stepText: string) => void
  ) => Promise<{ success: boolean; message: string; count?: number; error?: string }>;
  importExcelFile: (
    file: File,
    onProgress?: (percent: number, stepText: string) => void
  ) => Promise<{ success: boolean; message: string; count?: number; error?: string }>;
  loadSampleSheetData: (
    onProgress?: (percent: number, stepText: string) => void
  ) => Promise<{ success: boolean; message: string; count: number }>;
  importCSVText: (
    csvText: string,
    onProgress?: (percent: number, stepText: string) => void
  ) => Promise<{ success: boolean; count: number; error?: string }>;
  importEvaluationsFromExcel: (
    file: File,
    onProgress?: (percent: number, stepText: string) => void
  ) => Promise<{ success: boolean; message: string; count?: number; error?: string }>;
  clearSyncedData: (
    scope?: 'unsampled_only' | 'all_synced'
  ) => Promise<{ success: boolean; deletedCount: number; remainingCount: number; message: string }>;
  deduplicateExistingTickets: () => Promise<{
    success: boolean;
    removedCount: number;
    keptSampledCount: number;
    totalCount: number;
    message: string;
  }>;
  syncFirebaseCloudData: () => Promise<{ success: boolean; message: string; count?: number }>;
  syncFromRemoteConfig: () => Promise<{ success: boolean; message: string; count?: number }>;
  isFirebaseSyncing: boolean;

  // Sampling Evaluations & Workflow
  evaluations: SamplingEvaluation[];
  createSamplingEvaluation: (params: {
    ticket: Ticket;
    scores: IndicatorScore[];
    catatanAwalQA: string;
    isAiEvaluated?: boolean;
    aiAnalysis?: SamplingEvaluation['aiAnalysis'];
  }) => SamplingEvaluation;
  evaluateTicketWithAI: (ticket: Ticket) => Promise<{
    success: boolean;
    scores: IndicatorScore[];
    totalScore: number;
    aiAnalysis: any;
    isAi: boolean;
    error?: string;
  }>;
  submitPetugasAcceptance: (evaluationId: string) => void;
  submitPetugasSanggahan: (evaluationId: string, sanggahan: SanggahanData) => void;
  submitQaKeputusanAkhir: (evaluationId: string, keputusan: KeputusanAkhirData) => void;
  deleteEvaluationsByPeriod: (period: string) => Promise<{ success: boolean; message: string; count: number }>;
  resetSamplingEvaluation: (evaluationId: string) => Promise<{ success: boolean; message: string }>;

  // Calibration module
  calibrations: CalibrationRecord[];
  createCalibration: (params: {
    samplingEvaluation: SamplingEvaluation;
    scores: IndicatorScore[];
    catatanKalibrasi: string;
  }) => CalibrationRecord;
  uncalibratedEvaluations: SamplingEvaluation[];
  calibrationFilters: CalibrationFilterState;
  setCalibrationFilters: React.Dispatch<React.SetStateAction<CalibrationFilterState>>;
  filteredCalibrations: CalibrationRecord[];

  // Filtering
  filters: FilterState;
  setFilters: React.Dispatch<React.SetStateAction<FilterState>>;
  samplingFilters: SamplingFilterState;
  setSamplingFilters: React.Dispatch<React.SetStateAction<SamplingFilterState>>;
  resetSamplingFilters: () => void;
  filteredTickets: Ticket[];
  filteredEvaluations: SamplingEvaluation[];

  // Counters
  pendingPetugasCount: number;
  pendingQaRebuttalCount: number;

  // User Management Handlers (for QA and Admin)
  addUser: (user: Omit<User, 'id'>) => Promise<{ success: boolean; error?: string }>;
  updateUser: (id: string, updated: Partial<User>) => Promise<{ success: boolean; error?: string }>;
  deleteUser: (id: string) => Promise<{ success: boolean; error?: string }>;
  resetUsersToDefault: () => Promise<void>;
  bulkUsersCreate: (users: Omit<User, 'id'>[]) => Promise<void>;
  handleBulkCreate: () => void;
  clearAllData: () => void;

  // Active view
  activeTab: string;
  setActiveTab: (tab: string) => void;

  // Firebase Quota & Connection Status
  firestoreQuotaExceeded: boolean;
  isFirebaseConnected: boolean;
  firebaseError: string | null;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

const CURRENT_DATA_SCHEMA_VERSION = 12;

const STORAGE_KEYS = {
  USER: 'senada_user_session_v11',
  SESSION_START: 'senada_session_start_v11',
  SESSION_EXPIRES: 'senada_session_expires_v11',
  SAMPLING_FILTERS: 'senada_sampling_filters_v11',
  USERS_LIST: 'senada_users_list_v11_persistent',
  INDICATORS: 'senada_indicators_v11_persistent',
  TICKETS: 'senada_tickets_v11_persistent',
  EVALUATIONS: 'senada_evaluations_v11_persistent',
  CALIBRATIONS: 'senada_calibrations_v11_persistent',
  SHEET: 'senada_sheet_v11_persistent',
  SYNC_REV: 'senada_sync_rev_v11',
  SCHEMA_VERSION: 'senada_data_schema_version',
};

// Maximum session duration: 60 minutes (3,600,000 ms)
export const MAX_SESSION_DURATION_MS = 60 * 60 * 1000;

// SessionStorage wrapper: auto-cleared whenever browser window/tab is closed
export const safeSessionStorage = {
  getItem: (key: string): string | null => {
    try {
      if (typeof window === 'undefined' || !window.sessionStorage) return null;
      return window.sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key: string, value: string): void => {
    try {
      if (typeof window === 'undefined' || !window.sessionStorage) return;
      window.sessionStorage.setItem(key, value);
    } catch (err) {
      console.warn(`[SENADA SessionStorage] Error setting "${key}"`, err);
    }
  },
  removeItem: (key: string): void => {
    try {
      if (typeof window === 'undefined' || !window.sessionStorage) return;
      window.sessionStorage.removeItem(key);
    } catch {
      // Ignore
    }
  },
  clear: (): void => {
    try {
      if (typeof window === 'undefined' || !window.sessionStorage) return;
      window.sessionStorage.clear();
    } catch {
      // Ignore
    }
  },
};

// Safe storage wrapper for app data (tickets, evaluations, indicators)
const safeStorage = {
  getItem: (key: string): string | null => {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return null;
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key: string, value: string): void => {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      window.localStorage.setItem(key, value);
    } catch (err) {
      console.warn(`[SENADA Storage] QuotaExceededError on key "${key}". Cleaning non-essential keys...`, err);
      try {
        const allowed = Object.values(STORAGE_KEYS);
        for (let i = window.localStorage.length - 1; i >= 0; i--) {
          const k = window.localStorage.key(i);
          if (k && !allowed.includes(k)) {
            window.localStorage.removeItem(k);
          }
        }
        window.localStorage.setItem(key, value);
      } catch (retryErr) {
        console.warn(`[SENADA Storage] Could not persist "${key}". Operating in memory.`, retryErr);
      }
    }
  },
  removeItem: (key: string): void => {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      window.localStorage.removeItem(key);
    } catch {
      // Ignore
    }
  },
};

// Non-destructive schema compatibility check: never delete or overwrite already-synced data when upgrading app versions.
(() => {
  const prevVersion = Number(safeStorage.getItem(STORAGE_KEYS.SCHEMA_VERSION) || '0');
  if (prevVersion < CURRENT_DATA_SCHEMA_VERSION) {
    safeStorage.setItem(STORAGE_KEYS.SCHEMA_VERSION, String(CURRENT_DATA_SCHEMA_VERSION));
  }
})();

// Robust ticket synchronization & merging engine for Client, Server, and Netlify
export function mergeTicketsList(
  currentTickets: Ticket[],
  incomingTickets: Ticket[],
  evaluations: SamplingEvaluation[],
  mode: 'use_data' | 'append_data' = 'use_data'
): { nextTickets: Ticket[]; addedCount: number; totalCount: number } {
  const normKey = (no: unknown) => String(no ?? '').trim().toLowerCase();

  const sampledSet = new Set<string>();
  const evalMap = new Map<string, string>();
  evaluations.forEach((e) => {
    const key = normKey(e.nomorTiket || e.ticket?.nomorTiket);
    if (key) {
      sampledSet.add(key);
      evalMap.set(key, e.id);
    }
  });

  // Deduplicate existing tickets strictly by normalized nomorTiket (preferring sampled record)
  const existingSampledTickets: Ticket[] = [];
  const existingTicketMap = new Map<string, Ticket>();
  const dedupedExisting: Ticket[] = [];

  currentTickets.forEach((t) => {
    const rawNo = String(t.nomorTiket ?? '').trim();
    const key = normKey(rawNo);
    if (!key) return;
    const isSampled = Boolean(t.sampled) || sampledSet.has(key);
    const normalizedTicket: Ticket = {
      ...t,
      nomorTiket: rawNo,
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

  let nextTickets: Ticket[] = [];
  let addedCount = 0;

  if (mode === 'append_data') {
    nextTickets = [...dedupedExisting];
    for (const inc of incomingTickets) {
      const rawNo = String(inc.nomorTiket ?? '').trim();
      const key = normKey(rawNo);
      if (!key) continue;
      if (!existingTicketMap.has(key)) {
        const isSampled = sampledSet.has(key);
        const ticketToAdd: Ticket = {
          ...inc,
          nomorTiket: rawNo,
          kategori: cleanCategory(inc.kategori),
          sampled: isSampled,
          samplingId: isSampled ? evalMap.get(key) : undefined,
        };
        nextTickets.push(ticketToAdd);
        existingTicketMap.set(key, ticketToAdd);
        addedCount++;
      } else {
        // Preserve already-synced tickets verbatim; never read same nomorTiket as new data
        const index = nextTickets.findIndex((t) => normKey(t.nomorTiket) === key);
        if (index !== -1) {
          const existing = nextTickets[index];
          const isSampled = Boolean(existing.sampled) || sampledSet.has(key);
          nextTickets[index] = {
            ...existing,
            ...(existing.interaksi === undefined && inc.interaksi ? { interaksi: inc.interaksi } : {}),
            sampled: isSampled,
            samplingId: existing.samplingId || (isSampled ? evalMap.get(key) : undefined),
          };
        }
      }
    }
  } else {
    // Mode Gunakan Data: Ganti seluruh data yang belum disampling, pertahankan data yang telah disampling secara utuh, tanpa duplikasi nomorTiket
    const sampledTicketNumberMap = new Map<string, Ticket>();
    existingSampledTickets.forEach((t) => {
      const key = normKey(t.nomorTiket);
      if (key) sampledTicketNumberMap.set(key, t);
    });

    const incomingMap = new Map<string, Ticket>();
    for (const inc of incomingTickets) {
      const rawNo = String(inc.nomorTiket ?? '').trim();
      const key = normKey(rawNo);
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
            nomorTiket: rawNo,
            kategori: cleanCategory(inc.kategori),
            sampled: isSampled,
            samplingId: isSampled ? evalMap.get(key) : undefined,
          };

      incomingMap.set(key, processedTicket);
      addedCount++;
    }

    nextTickets = Array.from(incomingMap.values());
    for (const sTicket of existingSampledTickets) {
      const key = normKey(sTicket.nomorTiket);
      if (key && !incomingMap.has(key)) {
        nextTickets.unshift(sTicket);
      }
    }
  }

  return { nextTickets, addedCount, totalCount: nextTickets.length };
}

export const AppProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  // Firestore Quota & Connection tracker
  const [firestoreQuotaExceeded, setFirestoreQuotaExceeded] = useState(firestoreQuotaExceededGlobal);
  const [isFirebaseConnected, setIsFirebaseConnected] = useState(true);
  const [firebaseError, setFirebaseError] = useState<string | null>(null);

  useEffect(() => {
    const listener = (val: boolean) => setFirestoreQuotaExceeded(val);
    quotaListeners.add(listener);
    return () => {
      quotaListeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    testFirestoreConnection().then((res) => {
      setIsFirebaseConnected(res.connected);
      isFirebaseConnectedRef.current = res.connected;
      if (!res.connected && res.error) {
        setFirebaseError(res.error);
      } else {
        setFirebaseError(null);
      }
    });
  }, []);

  // Session expired notification state
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string | null>(null);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<number | null>(() => {
    const expiresStr = safeSessionStorage.getItem(STORAGE_KEYS.SESSION_EXPIRES);
    if (expiresStr) {
      const exp = Number(expiresStr);
      if (Date.now() < exp) return exp;
    }
    return null;
  });

  // 1. Current User: Stored exclusively in sessionStorage and bounded by 60 minutes
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    // Check if session has expired or if browser was closed
    const expiresStr = safeSessionStorage.getItem(STORAGE_KEYS.SESSION_EXPIRES);
    const saved = safeSessionStorage.getItem(STORAGE_KEYS.USER);

    if (saved && expiresStr) {
      const exp = Number(expiresStr);
      if (Date.now() < exp) {
        try {
          const parsed = JSON.parse(saved);
          if (parsed && parsed.id) return parsed;
        } catch (e) {
          console.error('Error parsing session user', e);
        }
      } else {
        // Expired after 60 minutes
        safeSessionStorage.removeItem(STORAGE_KEYS.USER);
        safeSessionStorage.removeItem(STORAGE_KEYS.SESSION_START);
        safeSessionStorage.removeItem(STORAGE_KEYS.SESSION_EXPIRES);
      }
    }
    return null;
  });

  // 2. Users list synced with Firestore
  const [users, setUsers] = useState<User[]>(() => {
    const saved = safeStorage.getItem(STORAGE_KEYS.USERS_LIST);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch {}
    }
    return INITIAL_USERS;
  });
  useEffect(() => {
    const unsubscribe = onSnapshot(
      collection(db, 'users'),
      async (snapshot) => {
        const usersList: User[] = [];
        snapshot.forEach((doc) => {
          usersList.push(doc.data() as User);
        });
        if (usersList.length > 0) {
          setUsers(usersList);
          safeStorage.setItem(STORAGE_KEYS.USERS_LIST, JSON.stringify(usersList));
        } else if (!snapshot.metadata.fromCache) {
          // Only seed defaults when confirmed empty on Firestore server (never overwrite on cold cache or updates)
          try {
            const serverSnap = await getDocsFromServer(collection(db, 'users'));
            if (serverSnap.empty) {
              if (!firestoreQuotaExceededGlobal) {
                const batchItems = INITIAL_USERS.map((u) => ({
                  path: 'users',
                  id: u.id,
                  data: u,
                }));
                await batchSetDocs(batchItems);
              }
              setUsers(INITIAL_USERS);
            }
          } catch {
            // Keep existing users on network error
          }
        }
      },
      (error) => {
        handleFirestoreError(error, 'onSnapshot', 'users');
        setUsers((prev) => (prev.length > 0 ? prev : INITIAL_USERS));
      }
    );
    return () => unsubscribe();
  }, []);

  // 3. Active Tab
  const [activeTab, setActiveTab] = useState<string>('dashboard');

  // 4. Indicators synced with Firestore (preserved verbatim without auto-rewriting saved weights/SOP on version updates)
  const [indicators, setIndicators] = useState<Indicator[]>(() => {
    const saved = safeStorage.getItem(STORAGE_KEYS.INDICATORS);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch {
        // fallback
      }
    }
    return INITIAL_INDICATORS;
  });

  useEffect(() => {
    const unsubscribe = onSnapshot(
      collection(db, 'indicators'),
      async (snapshot) => {
        const indList: Indicator[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          indList.push({ ...data, id: docSnap.id || data.id } as Indicator);
        });
        if (indList.length > 0) {
          indList.sort((a, b) => {
            const noA = a.nomorSOP ?? 999;
            const noB = b.nomorSOP ?? 999;
            if (noA !== noB) return noA - noB;
            return a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: 'base' });
          });
          setIndicators(indList);
          safeStorage.setItem(STORAGE_KEYS.INDICATORS, JSON.stringify(indList));
        } else if (!snapshot.metadata.fromCache) {
          try {
            const serverSnap = await getDocsFromServer(collection(db, 'indicators'));
            if (serverSnap.empty) {
              if (!firestoreQuotaExceededGlobal) {
                for (const ind of INITIAL_INDICATORS) {
                  await safeSetDoc(doc(db, 'indicators', ind.id), ind);
                }
              }
              setIndicators(INITIAL_INDICATORS);
              safeStorage.setItem(STORAGE_KEYS.INDICATORS, JSON.stringify(INITIAL_INDICATORS));
            }
          } catch {
            // Keep existing indicators on network error
          }
        }
      },
      (error) => {
        handleFirestoreError(error, 'onSnapshot', 'indicators');
      }
    );
    return () => unsubscribe();
  }, []);

  // 5. Tickets synced with Firebase Firestore & localStorage cache
  const [tickets, setTickets] = useState<Ticket[]>(() => {
    const saved = safeStorage.getItem(STORAGE_KEYS.TICKETS);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const normalized = parsed.map(normalizeSyncedTicketForRead);
          let cachedEvals: SamplingEvaluation[] = [];
          try {
            const savedEvals = safeStorage.getItem(STORAGE_KEYS.EVALUATIONS);
            if (savedEvals) {
              const parsedEvals = JSON.parse(savedEvals);
              if (Array.isArray(parsedEvals)) {
                cachedEvals = parsedEvals.map(normalizeSyncedEvaluationForRead);
              }
            }
          } catch {
            // ignore
          }
          const localDeletes = new Set(readLocalJson<string[]>(LOCAL_EVAL_DELETES_KEY, []));
          return deduplicateTicketsPrioritizingSampled(normalized, cachedEvals, localDeletes).tickets;
        }
      } catch {
        // fallback
      }
    }
    return [];
  });

  useEffect(() => {
    safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(tickets));
  }, [tickets]);

  // Real-time Firestore listener for tickets dataset (inline or chunked)
  useEffect(() => {
    const unsubscribe = onSnapshot(
      doc(db, 'tickets_data', 'current'),
      async (docSnap) => {
        setIsFirebaseConnected(true);
        isFirebaseConnectedRef.current = true;
        setFirebaseError(null);
        if (!docSnap.metadata.fromCache) {
          hasFirebaseTicketsHydratedRef.current = true;
        }
        if (!docSnap.exists()) return;
        const data = docSnap.data();
        if (!data) return;

        const incomingRev = Number(data.syncRevision || 0);
        const currentRev = Math.max(
          lastFirebaseRevisionRef.current,
          lastServerRevisionRef.current,
          Number(latestSheetConfigRef.current?.syncRevision || 0)
        );
        if (currentRev > 0 && incomingRev < currentRev) {
          return;
        }
        if (firestoreQuotaExceededGlobal && currentRev > 0 && incomingRev <= currentRev) {
          return;
        }
        if (
          data.chunked === true &&
          data.chunkBatchId &&
          lastLoadedBatchRef.current === data.chunkBatchId &&
          incomingRev <= lastFirebaseRevisionRef.current
        ) {
          return;
        }

        try {
          const loaded = await loadTicketsFromFirestoreData(data, false);
          if (loaded !== null) {
            if (loaded.length > 0 || data.cleared) {
              hasFirebaseTicketsHydratedRef.current = true;
              if (data.chunked && data.chunkBatchId) {
                lastLoadedBatchRef.current = data.chunkBatchId;
              }
              if (incomingRev > lastFirebaseRevisionRef.current) {
                lastFirebaseRevisionRef.current = incomingRev;
              }
              if (incomingRev > lastFirebaseConfigRevRef.current) {
                lastFirebaseConfigRevRef.current = incomingRev;
              }
              const reconciled = reconcileTicketsWithEvaluations(
                loaded,
                latestEvaluationsRef.current,
                false
              );
              setTickets(reconciled);
              latestTicketsRef.current = reconciled;
              safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(reconciled));
            }
          }
        } catch (err: any) {
          handleFirestoreError(err, OperationType.GET, 'ticket_chunks');
        }
      },
      (error) => {
        setIsFirebaseConnected(false);
        isFirebaseConnectedRef.current = false;
        setFirebaseError(error?.message || 'Koneksi Firestore terganggu');
        handleFirestoreError(error, OperationType.GET, 'tickets_data/current');
      }
    );
    return () => unsubscribe();
  }, []);

  // 6. Sampling Evaluations synced with Firebase Firestore & localStorage cache
  const [evaluations, setEvaluations] = useState<SamplingEvaluation[]>(() => {
    const saved = safeStorage.getItem(STORAGE_KEYS.EVALUATIONS);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed.map(normalizeSyncedEvaluationForRead);
      } catch {
        // fallback
      }
    }
    return [];
  });

  useEffect(() => {
    safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(evaluations));
  }, [evaluations]);

  // Real-time Firestore listener for sampling evaluations
  useEffect(() => {
    const unsubscribe = onSnapshot(
      collection(db, 'evaluations'),
      (snapshot) => {
        const evalList: SamplingEvaluation[] = [];
        snapshot.forEach((docSnap) => {
          evalList.push(normalizeSyncedEvaluationForRead(docSnap.data() as SamplingEvaluation));
        });
        // Avoid wiping cached evaluations if snapshot is transiently empty from local cache before server confirms
        if (evalList.length === 0 && snapshot.metadata.fromCache && latestEvaluationsRef.current.length > 0) {
          return;
        }
        const serverAheadOfFirebase =
          lastServerRevisionRef.current > lastFirebaseConfigRevRef.current;
        const mergedEvalList = mergeEvaluationsWithLocal(
          evalList,
          latestEvaluationsRef.current,
          firestoreQuotaExceededGlobal || serverAheadOfFirebase
        );
        setEvaluations(mergedEvalList);
        latestEvaluationsRef.current = mergedEvalList;
        safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(mergedEvalList));

        const reconciledTickets = reconcileTicketsWithEvaluations(
          latestTicketsRef.current,
          mergedEvalList,
          !snapshot.metadata.fromCache
        );
        if (reconciledTickets !== latestTicketsRef.current) {
          latestTicketsRef.current = reconciledTickets;
          setTickets(reconciledTickets);
          safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(reconciledTickets));
        }
      },
      (error) => {
        handleFirestoreError(error, 'onSnapshot', 'evaluations');
      }
    );
    return () => unsubscribe();
  }, []);

  // 7. Calibrations synced with Firebase Firestore & localStorage cache
  const [calibrations, setCalibrations] = useState<CalibrationRecord[]>(() => {
    const saved = safeStorage.getItem(STORAGE_KEYS.CALIBRATIONS);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed.map(normalizeSyncedCalibrationForRead);
      } catch {
        // fallback
      }
    }
    return [];
  });

  useEffect(() => {
    safeStorage.setItem(STORAGE_KEYS.CALIBRATIONS, JSON.stringify(calibrations));
  }, [calibrations]);

  // Real-time Firestore listener for calibrations
  useEffect(() => {
    const unsubscribe = onSnapshot(
      collection(db, 'calibrations'),
      (snapshot) => {
        const calList: CalibrationRecord[] = [];
        snapshot.forEach((docSnap) => {
          calList.push(normalizeSyncedCalibrationForRead(docSnap.data() as CalibrationRecord));
        });
        if (calList.length === 0 && snapshot.metadata.fromCache && latestCalibrationsRef.current.length > 0) {
          return;
        }
        const serverAheadOfFirebase =
          lastServerRevisionRef.current > lastFirebaseConfigRevRef.current;
        const mergedCalList = mergeCalibrationsWithLocal(
          calList,
          latestCalibrationsRef.current,
          firestoreQuotaExceededGlobal || serverAheadOfFirebase
        );
        setCalibrations(mergedCalList);
        latestCalibrationsRef.current = mergedCalList;
        safeStorage.setItem(STORAGE_KEYS.CALIBRATIONS, JSON.stringify(mergedCalList));
      },
      (error) => {
        handleFirestoreError(error, 'onSnapshot', 'calibrations');
      }
    );
    return () => unsubscribe();
  }, []);

  // 8. Google Sheet config synced with Firebase Firestore & localStorage cache
  const [sheetConfig, setSheetConfig] = useState<GoogleSheetConfig>(() => {
    const saved = safeStorage.getItem(STORAGE_KEYS.SHEET);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        // fallback
      }
    }
    return {
      url: null,
      autoSync: false,
      totalSyncedRows: 0,
      totalEvaluations: 0,
      totalCalibrations: 0,
      status: 'idle',
    };
  });

  useEffect(() => {
    safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(sheetConfig));
  }, [sheetConfig]);

  // Real-time Firestore listener for sheet config
  useEffect(() => {
    const unsubscribe = onSnapshot(
      doc(db, 'config', 'sheetConfig'),
      (docSnap) => {
        setIsFirebaseConnected(true);
        isFirebaseConnectedRef.current = true;
        if (!docSnap.metadata.fromCache) {
          hasFirebaseConfigHydratedRef.current = true;
        }
        if (!docSnap.exists()) return;
        const cfg = docSnap.data() as GoogleSheetConfig;
        if (!cfg || typeof cfg !== 'object') return;
        const incomingRev = Number(cfg.syncRevision || 0);
        const currentRev = Math.max(
          lastFirebaseRevisionRef.current,
          lastServerRevisionRef.current,
          Number(latestSheetConfigRef.current?.syncRevision || 0)
        );
        if (currentRev > 0 && incomingRev < currentRev) {
          return;
        }
        if (firestoreQuotaExceededGlobal && currentRev > 0 && incomingRev <= currentRev) {
          return;
        }
        if (incomingRev > lastFirebaseRevisionRef.current) {
          lastFirebaseRevisionRef.current = incomingRev;
        }
        if (incomingRev > lastFirebaseConfigRevRef.current) {
          lastFirebaseConfigRevRef.current = incomingRev;
        }
        setSheetConfig(cfg);
        latestSheetConfigRef.current = cfg;
        safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(cfg));
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, 'config/sheetConfig');
      }
    );
    return () => unsubscribe();
  }, []);

  const [isFirebaseSyncing, setIsFirebaseSyncing] = useState(false);

  // Refs & remote hydration state for cross-device / cross-IP sync
  const [isHydratingRemoteSync, setIsHydratingRemoteSync] = useState(false);
  const latestTicketsRef = useRef<Ticket[]>(tickets);
  const latestEvaluationsRef = useRef<SamplingEvaluation[]>(evaluations);
  const latestCalibrationsRef = useRef<CalibrationRecord[]>(calibrations);
  const latestSheetConfigRef = useRef<GoogleSheetConfig>(sheetConfig);
  const currentUserRef = useRef<User | null>(currentUser);
  const lastFirebaseRevisionRef = useRef<number>(0);
  const lastFirebaseConfigRevRef = useRef<number>(0);
  const lastServerRevisionRef = useRef<number>(0);
  const hasFirebaseTicketsHydratedRef = useRef<boolean>(false);
  const hasFirebaseConfigHydratedRef = useRef<boolean>(false);
  const isFirebaseConnectedRef = useRef<boolean>(true);
  const lastLoadedBatchRef = useRef<string>('');

  useEffect(() => {
    latestTicketsRef.current = tickets;
  }, [tickets]);

  useEffect(() => {
    latestEvaluationsRef.current = evaluations;
  }, [evaluations]);

  useEffect(() => {
    latestCalibrationsRef.current = calibrations;
  }, [calibrations]);

  useEffect(() => {
    latestSheetConfigRef.current = sheetConfig;
  }, [sheetConfig]);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  // 9. Filters
  const [filters, setFilters] = useState<FilterState>({
    periode: 'all',
    namaPetugas: 'all',
    kategori: 'all',
    status: 'all',
  });

  const [calibrationFilters, setCalibrationFilters] = useState<CalibrationFilterState>({
    periode: 'all',
    namaPetugas: 'all',
    namaQA: 'all',
    kategori: 'all',
    pokokMasalah: 'all',
    topikMasalah: 'all',
  });

  const DEFAULT_SAMPLING_FILTERS: SamplingFilterState = {
    namaPetugas: 'all',
    kategori: 'all',
    pokokMasalah: 'all',
    topikMasalah: 'all',
    searchQuery: '',
  };

  const [samplingFilters, setSamplingFilters] = useState<SamplingFilterState>(() => {
    const hasSession = Boolean(safeSessionStorage.getItem(STORAGE_KEYS.USER));
    if (!hasSession) return DEFAULT_SAMPLING_FILTERS;
    const saved = safeSessionStorage.getItem(STORAGE_KEYS.SAMPLING_FILTERS);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          return {
            namaPetugas: typeof parsed.namaPetugas === 'string' ? parsed.namaPetugas : 'all',
            kategori: typeof parsed.kategori === 'string' ? parsed.kategori : 'all',
            pokokMasalah: typeof parsed.pokokMasalah === 'string' ? parsed.pokokMasalah : 'all',
            topikMasalah: typeof parsed.topikMasalah === 'string' ? parsed.topikMasalah : 'all',
            searchQuery: typeof parsed.searchQuery === 'string' ? parsed.searchQuery : '',
          };
        }
      } catch {
        // Ignore parse error
      }
    }
    return DEFAULT_SAMPLING_FILTERS;
  });

  const resetSamplingFilters = React.useCallback(() => {
    setSamplingFilters(DEFAULT_SAMPLING_FILTERS);
    safeSessionStorage.removeItem(STORAGE_KEYS.SAMPLING_FILTERS);
  }, []);

  useEffect(() => {
    if (currentUser) {
      safeSessionStorage.setItem(STORAGE_KEYS.SAMPLING_FILTERS, JSON.stringify(samplingFilters));
    }
  }, [samplingFilters, currentUser]);

  // Sync currentUser session exclusively to sessionStorage
  useEffect(() => {
    if (currentUser) {
      safeSessionStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(currentUser));
    } else {
      safeSessionStorage.removeItem(STORAGE_KEYS.USER);
      safeSessionStorage.removeItem(STORAGE_KEYS.SESSION_START);
      safeSessionStorage.removeItem(STORAGE_KEYS.SESSION_EXPIRES);
      safeSessionStorage.removeItem(STORAGE_KEYS.SAMPLING_FILTERS);
    }
    // Strictly remove user from localStorage to ensure closing browser forces logout
    safeStorage.removeItem(STORAGE_KEYS.USER);
  }, [currentUser]);

  // Session monitor: Automatically logs out when 60 minutes limit is reached or on browser focus
  const resetSessionTimer = React.useCallback(() => {
    const now = Date.now();
    const newExpiresAt = now + MAX_SESSION_DURATION_MS;
    setSessionExpiresAt(newExpiresAt);
    safeSessionStorage.setItem(STORAGE_KEYS.SESSION_EXPIRES, newExpiresAt.toString());
  }, []);

  useEffect(() => {
    if (!currentUser || !sessionExpiresAt) return;

    const checkSessionExpiration = () => {
      const now = Date.now();
      if (now >= sessionExpiresAt) {
        logout('Sesi login Anda telah berakhir (maksimal 60 menit). Silakan masuk kembali.');
      }
    };

    // Initial check
    checkSessionExpiration();

    // Check periodically every 5 seconds
    const interval = setInterval(checkSessionExpiration, 5000);

    // Also check when tab becomes active / window receives focus
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        checkSessionExpiration();
      }
    };
    window.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    // Activity tracker
    let lastActivityTime = 0;
    const handleActivity = () => {
      const now = Date.now();
      if (now - lastActivityTime > 10000) { // Throttle resets to max once per 10s
        lastActivityTime = now;
        resetSessionTimer();
      }
    };
    const activityEvents = ['mousedown', 'keydown', 'scroll', 'touchstart'];
    activityEvents.forEach(event => window.addEventListener(event, handleActivity));

    return () => {
      clearInterval(interval);
      window.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      activityEvents.forEach(event => window.removeEventListener(event, handleActivity));
    };
  }, [currentUser, sessionExpiresAt, resetSessionTimer]);

  useEffect(() => {
    safeStorage.setItem(STORAGE_KEYS.USERS_LIST, JSON.stringify(users));
  }, [users]);

  useEffect(() => {
    safeStorage.setItem(STORAGE_KEYS.INDICATORS, JSON.stringify(indicators));
  }, [indicators]);

  useEffect(() => {
    safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(tickets));
  }, [tickets]);

  useEffect(() => {
    safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(evaluations));
  }, [evaluations]);

  useEffect(() => {
    safeStorage.setItem(STORAGE_KEYS.CALIBRATIONS, JSON.stringify(calibrations));
  }, [calibrations]);

  useEffect(() => {
    safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(sheetConfig));
  }, [sheetConfig]);

  // ==========================================
  // MULTI-IP, MULTI-DEVICE, REALTIME SERVER SYNC
  // ==========================================
  const callServerApi = useCallback(async (endpoint: string, method = 'POST', body?: any, timeoutMs = 20000) => {
    try {
      const res = await fetch(`/api/data${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal:
          typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
            ? AbortSignal.timeout(timeoutMs)
            : undefined,
      });
      if (!res.ok) {
        console.warn(`[Server API] ${endpoint} returned status ${res.status}`);
        return null;
      }
      return await res.json();
    } catch (err) {
      console.warn(`[Server API] ${endpoint} network error:`, err);
      return null;
    }
  }, []);

  const applyServerDb = useCallback((dbData: any) => {
    if (!dbData || typeof dbData !== 'object') return;

    const todayPacific = getPacificDateStr();
    if (typeof dbData.firestoreWriteQuotaDate === 'string' && dbData.firestoreWriteQuotaDate) {
      serverReportedQuotaDate = dbData.firestoreWriteQuotaDate;
      if (dbData.firestoreWriteQuotaDate === todayPacific && !firestoreQuotaExceededGlobal) {
        notifyQuotaExceeded(true, false);
      }
    }

    const incomingCfg =
      dbData.sheetConfig && typeof dbData.sheetConfig === 'object'
        ? (dbData.sheetConfig as GoogleSheetConfig)
        : null;
    const currentCfg = latestSheetConfigRef.current;
    const incomingRev = Number(incomingCfg?.syncRevision || 0);
    if (incomingRev > lastServerRevisionRef.current) {
      lastServerRevisionRef.current = incomingRev;
    }
    const currentRev = Math.max(
      Number(currentCfg?.syncRevision || 0),
      lastFirebaseRevisionRef.current
    );

    const hasIncomingSyncedPayload =
      (Array.isArray(dbData.tickets) && dbData.tickets.length > 0) ||
      (Array.isArray(dbData.evaluations) && dbData.evaluations.length > 0) ||
      (Array.isArray(dbData.calibrations) && dbData.calibrations.length > 0) ||
      incomingCfg?.status === 'cleared';

    // Never allow a fresh/empty server database snapshot (after redeploy/version update) to overwrite existing synced data
    if (!hasIncomingSyncedPayload && incomingRev === 0) {
      return;
    }

    const serverIsNewerThanFirebase =
      incomingRev > 0 && incomingRev > lastFirebaseConfigRevRef.current;

    // Firebase Firestore is authoritative across devices & IPs whenever connected, not quota-exceeded, and not behind the server DB.
    const firebaseAuthoritativeReady =
      !firestoreQuotaExceededGlobal &&
      !serverIsNewerThanFirebase &&
      isFirebaseConnectedRef.current &&
      (hasFirebaseTicketsHydratedRef.current || hasFirebaseConfigHydratedRef.current);

    if (firebaseAuthoritativeReady && incomingRev <= currentRev) {
      return;
    }
    if (currentRev > 0 && incomingRev > 0 && incomingRev < currentRev) {
      return;
    }
    if (currentRev > 0 && incomingRev === 0 && !serverIsNewerThanFirebase) {
      return;
    }
    if (!firestoreQuotaExceededGlobal && isFirebaseConnectedRef.current && incomingRev === 0) {
      return;
    }

    const canHydrateUsersFromServer =
      Array.isArray(dbData.users) &&
      dbData.users.length > 0 &&
      (!hasFirebaseTicketsHydratedRef.current || firestoreQuotaExceededGlobal || serverIsNewerThanFirebase);
    if (canHydrateUsersFromServer) {
      setUsers(dbData.users);
      safeStorage.setItem(STORAGE_KEYS.USERS_LIST, JSON.stringify(dbData.users));
    }

    const canHydrateIndicatorsFromServer =
      Array.isArray(dbData.indicators) &&
      dbData.indicators.length > 0 &&
      (!hasFirebaseTicketsHydratedRef.current || firestoreQuotaExceededGlobal || serverIsNewerThanFirebase);
    if (canHydrateIndicatorsFromServer) {
      setIndicators(dbData.indicators);
      safeStorage.setItem(STORAGE_KEYS.INDICATORS, JSON.stringify(dbData.indicators));
    }

    const shouldClearFromServer = incomingCfg?.status === 'cleared' && incomingRev > currentRev;

    if (Array.isArray(dbData.deletedEvaluationIds) && dbData.deletedEvaluationIds.length > 0) {
      const deletedIdsArr: string[] = (dbData.deletedEvaluationIds as unknown[])
        .map((id) => String(id || '').trim())
        .filter(Boolean);
      const srvDeletedSet = new Set<string>(deletedIdsArr);
      const localUpserts = readLocalJson<Record<string, SamplingEvaluation>>(LOCAL_EVAL_UPSERTS_KEY, {});
      let upsertsChanged = false;
      for (const delId of srvDeletedSet) {
        if (localUpserts[delId]) {
          delete localUpserts[delId];
          upsertsChanged = true;
        }
      }
      if (upsertsChanged) {
        writeLocalJson(LOCAL_EVAL_UPSERTS_KEY, localUpserts);
      }
      const existingDeletes = new Set<string>(readLocalJson<string[]>(LOCAL_EVAL_DELETES_KEY, []));
      for (const delId of srvDeletedSet) {
        existingDeletes.add(delId);
      }
      writeLocalJson(LOCAL_EVAL_DELETES_KEY, Array.from(existingDeletes).slice(-300));
    }

    let nextMergedEvals = latestEvaluationsRef.current;
    if (
      Array.isArray(dbData.evaluations) &&
      (!hasFirebaseTicketsHydratedRef.current || firestoreQuotaExceededGlobal || serverIsNewerThanFirebase)
    ) {
      const canApplyServerEvals =
        incomingRev > currentRev ||
        serverIsNewerThanFirebase ||
        (dbData.evaluations.length > 0 && incomingRev >= currentRev) ||
        (dbData.evaluations.length > 0 && latestEvaluationsRef.current.length === 0) ||
        shouldClearFromServer;
      if (canApplyServerEvals) {
        const normalizedEvals = (dbData.evaluations as SamplingEvaluation[]).map(normalizeSyncedEvaluationForRead);
        nextMergedEvals = mergeEvaluationsWithLocal(normalizedEvals, latestEvaluationsRef.current, false);
        setEvaluations(nextMergedEvals);
        latestEvaluationsRef.current = nextMergedEvals;
        safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(nextMergedEvals));
      }
    }
    if (
      Array.isArray(dbData.calibrations) &&
      (!hasFirebaseTicketsHydratedRef.current || firestoreQuotaExceededGlobal || serverIsNewerThanFirebase)
    ) {
      const canApplyServerCals =
        incomingRev > currentRev ||
        serverIsNewerThanFirebase ||
        (dbData.calibrations.length > 0 && incomingRev >= currentRev) ||
        (dbData.calibrations.length > 0 && latestCalibrationsRef.current.length === 0) ||
        shouldClearFromServer;
      if (canApplyServerCals) {
        const normalizedCals = (dbData.calibrations as CalibrationRecord[]).map(
          normalizeSyncedCalibrationForRead
        );
        const mergedCals = mergeCalibrationsWithLocal(normalizedCals, latestCalibrationsRef.current, false);
        setCalibrations(mergedCals);
        latestCalibrationsRef.current = mergedCals;
        safeStorage.setItem(STORAGE_KEYS.CALIBRATIONS, JSON.stringify(mergedCals));
      }
    }
    if (Array.isArray(dbData.tickets)) {
      const canApplyServerTickets =
        (dbData.tickets.length > 0 && (incomingRev > currentRev || serverIsNewerThanFirebase)) ||
        (dbData.tickets.length > 0 && latestTicketsRef.current.length === 0 && !hasFirebaseTicketsHydratedRef.current) ||
        shouldClearFromServer;

      if (canApplyServerTickets) {
        const preserved = reconcileTicketsWithEvaluations(
          dbData.tickets.map(normalizeSyncedTicketForRead),
          nextMergedEvals,
          true
        );
        setTickets(preserved);
        latestTicketsRef.current = preserved;
        safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(preserved));
      } else if (nextMergedEvals !== latestEvaluationsRef.current) {
        const reconciled = reconcileTicketsWithEvaluations(latestTicketsRef.current, nextMergedEvals, true);
        if (reconciled !== latestTicketsRef.current) {
          setTickets(reconciled);
          latestTicketsRef.current = reconciled;
          safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(reconciled));
        }
      }
    }
    if (incomingCfg && (incomingRev > currentRev || serverIsNewerThanFirebase)) {
      if (incomingRev > lastFirebaseRevisionRef.current) {
        lastFirebaseRevisionRef.current = incomingRev;
      }
      const mergedCfg: GoogleSheetConfig = {
        ...currentCfg,
        ...incomingCfg,
        totalEvaluations: nextMergedEvals.length,
        totalCalibrations: latestCalibrationsRef.current.length,
      };
      setSheetConfig(mergedCfg);
      latestSheetConfigRef.current = mergedCfg;
      safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(mergedCfg));
    }
  }, []);

  const fetchRemoteSheetData = useCallback(
    async (
      targetUrl: string,
      onProgress?: (percent: number, stepText: string) => void
    ): Promise<string> => {
      let rawData = '';
      let fetchError: string | null = null;

      // 1. Try server proxy endpoint first
      try {
        const res = await fetch('/api/proxy-sheet', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: targetUrl }),
        });

        const rawText = await res.text();
        let json: any = null;

        if (rawText && rawText.trim()) {
          try {
            json = JSON.parse(rawText);
          } catch {
            if (res.ok && !rawText.trim().startsWith('<!DOCTYPE') && !rawText.trim().startsWith('<html')) {
              rawData = rawText;
            }
          }
        }

        if (json && json.success && json.csv) {
          rawData = json.csv;
        } else if (json && json.error) {
          fetchError = json.error;
        } else if (!res.ok) {
          fetchError = `Server proxy merespons HTTP ${res.status}: ${res.statusText || 'Terjadi gangguan jaringan'}`;
        }
      } catch (err: any) {
        console.warn('Proxy fetch failed, attempting direct browser fetch:', err);
        fetchError = err?.message || 'Gagal menghubungi server proxy';
      }

      // 2. Direct browser fetch fallback
      if (!rawData) {
        onProgress?.(45, 'Mencoba koneksi langsung ke webservice/spreadsheet...');
        try {
          const directRes = await fetch(targetUrl, {
            headers: { Accept: 'application/json, text/csv, text/plain, */*' },
          });
          const directText = await directRes.text();
          if (
            directRes.ok &&
            directText.trim() &&
            !directText.trim().startsWith('<!DOCTYPE') &&
            !directText.trim().startsWith('<html')
          ) {
            rawData = directText;
            fetchError = null;
          }
        } catch (directErr) {
          console.warn('Direct fetch notice:', directErr);
        }

        // 3. Google Sheets Export format=csv and GViz fallbacks
        if (!rawData) {
          const sheetIdMatch =
            targetUrl.match(/\/spreadsheets(?:\/u\/\d+)?\/d\/([a-zA-Z0-9-_]+)/) ||
            targetUrl.match(/[?&]id=([a-zA-Z0-9-_]+)/);
          const gidMatch = targetUrl.match(/[#&?]gid=([0-9]+)/);
          const gid = gidMatch ? gidMatch[1] : '0';

          if (sheetIdMatch) {
            const sheetId = sheetIdMatch[1];
            onProgress?.(55, 'Mengakses endpoint ekspor resmi Google Sheets...');
            try {
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 15000);
              const expDirect = await fetch(
                `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`,
                { signal: controller.signal }
              );
              clearTimeout(timeoutId);
              const expText = await expDirect.text();
              if (
                expDirect.ok &&
                expText.trim() &&
                !expText.trim().startsWith('<!DOCTYPE') &&
                !expText.trim().startsWith('<html')
              ) {
                rawData = expText;
                fetchError = null;
              }
            } catch {
              // fallback to gviz
            }

            if (!rawData) {
              try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 15000);
                const gvizDirect = await fetch(
                  `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&gid=${gid}&tq=${encodeURIComponent('select *')}`,
                  { signal: controller.signal }
                );
                clearTimeout(timeoutId);
                const gvizText = await gvizDirect.text();
                if (
                  gvizDirect.ok &&
                  gvizText.trim() &&
                  !gvizText.trim().startsWith('<!DOCTYPE') &&
                  !gvizText.trim().startsWith('<html')
                ) {
                  rawData = gvizText;
                  fetchError = null;
                }
              } catch {
                // ignore
              }
            }
          }
        }

        // 4. Public CORS Proxy Fallback (for static/Netlify hosts where Apps Script is blocked by CORS)
        if (!rawData) {
          onProgress?.(60, 'Mencoba koneksi CORS proxy untuk hosting statis/Netlify...');
          const corsProxies = [
            `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`,
            `https://corsproxy.io/?url=${encodeURIComponent(targetUrl)}`,
          ];
          for (const proxyUrl of corsProxies) {
            if (rawData) break;
            try {
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 12000);
              const pRes = await fetch(proxyUrl, { signal: controller.signal });
              clearTimeout(timeoutId);
              const pText = await pRes.text();
              if (
                pRes.ok &&
                pText.trim() &&
                !pText.trim().startsWith('<!DOCTYPE') &&
                !pText.trim().startsWith('<html')
              ) {
                rawData = pText;
                fetchError = null;
                break;
              }
            } catch {
              // try next
            }
          }
        }
      }

      if (!rawData || !rawData.trim()) {
        const detailedMsg =
          fetchError ||
          'Webservice atau Google Sheet mengembalikan data kosong (0 byte). Pastikan tautan aktif, Google Apps Script telah di-deploy dengan opsi "Who has access: Anyone", atau pengaturan Google Sheet diset ke "Anyone with the link can view".';
        throw new Error(detailedMsg);
      }

      return rawData;
    },
    []
  );

  const pushLocalMutationsToServer = useCallback(async () => {
    const localUpserts = readLocalJson<Record<string, SamplingEvaluation>>(LOCAL_EVAL_UPSERTS_KEY, {});
    const localCalUpserts = readLocalJson<Record<string, CalibrationRecord>>(LOCAL_CAL_UPSERTS_KEY, {});
    const localDeletes = readLocalJson<string[]>(LOCAL_EVAL_DELETES_KEY, []);
    const upsertsArr = Object.values(localUpserts);
    const calUpsertsArr = Object.values(localCalUpserts);
    if (upsertsArr.length === 0 && calUpsertsArr.length === 0 && localDeletes.length === 0) {
      return null;
    }
    const res = await callServerApi('/merge-local', 'POST', {
      evaluations: upsertsArr,
      calibrations: calUpsertsArr,
      deletedEvaluationIds: localDeletes,
    });
    if (res && res.success && res.db) {
      applyServerDb(res.db);
    }
    return res;
  }, [callServerApi, applyServerDb]);

  const syncFirebaseCloudData = useCallback(async (): Promise<{ success: boolean; message: string; count?: number }> => {
    setIsFirebaseSyncing(true);
    setIsHydratingRemoteSync(true);
    try {
      // Only clear persisted daily write-quota lock automatically after Pacific midnight rollover
      if (
        firestoreQuotaExceededGlobal &&
        !isPersistedQuotaExceededToday() &&
        serverReportedQuotaDate !== getPacificDateStr()
      ) {
        notifyQuotaExceeded(false);
      }

      // 1. Fetch sheet config directly from Firebase Firestore server
      const cfgRef = doc(db, 'config', 'sheetConfig');
      let cfgFromServer = true;
      const cfgDoc = await getDocFromServer(cfgRef).catch(() => {
        cfgFromServer = false;
        return getDoc(cfgRef);
      });
      if (cfgFromServer) {
        hasFirebaseConfigHydratedRef.current = true;
      }
      if (cfgDoc.exists()) {
        const cfg = cfgDoc.data() as GoogleSheetConfig;
        const incomingRev = Number(cfg?.syncRevision || 0);
        if (incomingRev > lastFirebaseConfigRevRef.current) {
          lastFirebaseConfigRevRef.current = incomingRev;
        }
        const currentLocalRev = Math.max(
          lastFirebaseRevisionRef.current,
          lastServerRevisionRef.current,
          Number(latestSheetConfigRef.current?.syncRevision || 0)
        );
        if (!firestoreQuotaExceededGlobal || incomingRev > currentLocalRev) {
          if (incomingRev >= currentLocalRev) {
            if (cfgFromServer || incomingRev > lastFirebaseRevisionRef.current) {
              lastFirebaseRevisionRef.current = incomingRev;
            }
            setSheetConfig(cfg);
            latestSheetConfigRef.current = cfg;
            safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(cfg));
          }
        }
      }

      const serverAheadOfFirebase =
        lastServerRevisionRef.current > lastFirebaseConfigRevRef.current;

      // 2. Fetch evaluations first so ticket reconciliation stays consistent
      let evalFromServer = true;
      const evalSnap = await getDocsFromServer(collection(db, 'evaluations')).catch(() => {
        evalFromServer = false;
        return getDocs(collection(db, 'evaluations'));
      });
      const evalList: SamplingEvaluation[] = [];
      evalSnap.forEach((d) => evalList.push(normalizeSyncedEvaluationForRead(d.data() as SamplingEvaluation)));
      let mergedEvalList = latestEvaluationsRef.current;
      if (evalFromServer || evalList.length > 0) {
        mergedEvalList = mergeEvaluationsWithLocal(
          evalList,
          latestEvaluationsRef.current,
          firestoreQuotaExceededGlobal || serverAheadOfFirebase
        );
        setEvaluations(mergedEvalList);
        latestEvaluationsRef.current = mergedEvalList;
        safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(mergedEvalList));
      }

      // 3. Fetch tickets dataset directly from Firebase Firestore server (inline or chunked)
      const ticketsRef = doc(db, 'tickets_data', 'current');
      let ticketsFromServer = true;
      const ticketDoc = await getDocFromServer(ticketsRef).catch(() => {
        ticketsFromServer = false;
        return getDoc(ticketsRef);
      });
      if (ticketsFromServer) {
        hasFirebaseTicketsHydratedRef.current = true;
      }
      if (ticketDoc.exists()) {
        const data = ticketDoc.data();
        const rev = Number(data.syncRevision || 0);
        if (rev > lastFirebaseConfigRevRef.current) {
          lastFirebaseConfigRevRef.current = rev;
        }
        const currentLocalRev = Math.max(
          lastFirebaseRevisionRef.current,
          lastServerRevisionRef.current,
          Number(latestSheetConfigRef.current?.syncRevision || 0)
        );
        const shouldSkipOldTickets =
          (firestoreQuotaExceededGlobal || lastServerRevisionRef.current > rev) &&
          latestTicketsRef.current.length > 0 &&
          currentLocalRev > rev;

        if (!shouldSkipOldTickets) {
          const loaded = await loadTicketsFromFirestoreData(data, true);
          if (loaded !== null && (loaded.length > 0 || (ticketsFromServer && data.cleared))) {
            hasFirebaseTicketsHydratedRef.current = true;
            if (rev > lastFirebaseRevisionRef.current) {
              lastFirebaseRevisionRef.current = rev;
            }
            if (data.chunked && data.chunkBatchId) {
              lastLoadedBatchRef.current = data.chunkBatchId;
            }
            const reconciled = reconcileTicketsWithEvaluations(loaded, mergedEvalList, evalFromServer);
            setTickets(reconciled);
            latestTicketsRef.current = reconciled;
            safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(reconciled));
          }
        } else {
          const reconciled = reconcileTicketsWithEvaluations(latestTicketsRef.current, mergedEvalList, evalFromServer);
          if (reconciled !== latestTicketsRef.current) {
            setTickets(reconciled);
            latestTicketsRef.current = reconciled;
            safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(reconciled));
          }
        }
      }

      // 4. Fetch calibrations directly from Firebase Firestore server
      let calFromServer = true;
      const calSnap = await getDocsFromServer(collection(db, 'calibrations')).catch(() => {
        calFromServer = false;
        return getDocs(collection(db, 'calibrations'));
      });
      const calList: CalibrationRecord[] = [];
      calSnap.forEach((d) => calList.push(normalizeSyncedCalibrationForRead(d.data() as CalibrationRecord)));
      if (calFromServer || calList.length > 0) {
        const mergedCalList = mergeCalibrationsWithLocal(
          calList,
          latestCalibrationsRef.current,
          firestoreQuotaExceededGlobal || serverAheadOfFirebase
        );
        setCalibrations(mergedCalList);
        latestCalibrationsRef.current = mergedCalList;
        safeStorage.setItem(STORAGE_KEYS.CALIBRATIONS, JSON.stringify(mergedCalList));
      }

      setIsFirebaseConnected(true);
      isFirebaseConnectedRef.current = true;
      setFirebaseError(null);

      // When write quota is exceeded, ensure local QA/device mutations are merged with the shared server DB
      if (firestoreQuotaExceededGlobal) {
        await pushLocalMutationsToServer();
      }

      return {
        success: true,
        message: firestoreQuotaExceededGlobal
          ? `Sinkronisasi Mode Lokal & Server berhasil (${latestTicketsRef.current.length} tiket, ${latestEvaluationsRef.current.length} sampling, ${latestCalibrationsRef.current.length} kalibrasi).`
          : `Sinkronisasi Firebase berhasil. Data terbaru (${latestTicketsRef.current.length} tiket, ${latestEvaluationsRef.current.length} sampling, ${latestCalibrationsRef.current.length} kalibrasi) telah diperbarui di aplikasi.`,
        count: latestTicketsRef.current.length,
      };
    } catch (err: any) {
      if (isQuotaError(err)) {
        notifyQuotaExceeded(true);
      }
      setIsFirebaseConnected(false);
      isFirebaseConnectedRef.current = false;
      setFirebaseError(err?.message || 'Gagal menyinkronkan data dari server Firebase.');
      await pushLocalMutationsToServer();
      return {
        success: false,
        message: err?.message || 'Gagal menyinkronkan data dari server Firebase.',
      };
    } finally {
      setIsFirebaseSyncing(false);
      setIsHydratingRemoteSync(false);
    }
  }, [pushLocalMutationsToServer]);

  const syncFromRemoteConfig = syncFirebaseCloudData;

  // Initial Firebase Cloud Sync + Focus/Visibility Refresh for Cross-Device & Cross-IP Consistency
  useEffect(() => {
    syncFirebaseCloudData();

    let lastVisibilitySyncAt = Date.now();
    const handleVisibilityRefresh = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastVisibilitySyncAt > 30000) {
        lastVisibilitySyncAt = Date.now();
        syncFirebaseCloudData();
      }
    };
    window.addEventListener('visibilitychange', handleVisibilityRefresh);
    window.addEventListener('focus', handleVisibilityRefresh);

    return () => {
      window.removeEventListener('visibilitychange', handleVisibilityRefresh);
      window.removeEventListener('focus', handleVisibilityRefresh);
    };
  }, [syncFirebaseCloudData]);

  // Secondary Local Server Sync (SSE + Fallback only when Firebase is offline or quota exceeded)
  useEffect(() => {
    // 1. Merge any device-local mutations first, then load from Server
    pushLocalMutationsToServer().then((mergeRes) => {
      if (!mergeRes) {
        callServerApi('', 'GET').then((res) => {
          if (res && res.success && res.db) {
            applyServerDb(res.db);
          }
        });
      }
    });

    // 2. Realtime updates via Server-Sent Events (SSE)
    let eventSource: EventSource | null = null;
    try {
      eventSource = new EventSource('/api/data/events');
      eventSource.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (payload && payload.db) {
            applyServerDb(payload.db);
          }
        } catch {
          // ignore heartbeat / ping
        }
      };
      eventSource.onerror = () => {
        // Browser automatically reconnects EventSource
      };
    } catch (err) {
      console.warn('[SSE] EventSource init error:', err);
    }

    // 3. Fallback poll every 10 seconds only when quota exceeded or Firebase offline
    const pollInterval = setInterval(() => {
      if (!isFirebaseConnectedRef.current || firestoreQuotaExceededGlobal) {
        callServerApi('', 'GET').then((res) => {
          if (res && res.success && res.db) {
            applyServerDb(res.db);
          }
        });
      }
    }, 10000);

    return () => {
      if (eventSource) {
        eventSource.close();
      }
      clearInterval(pollInterval);
    };
  }, [callServerApi, applyServerDb, pushLocalMutationsToServer]);

  // Total Indicator Weight
  const totalIndicatorWeight = useMemo(() => {
    return indicators.reduce((acc, ind) => acc + (Number(ind.bobot) || 0), 0);
  }, [indicators]);

  // User Management Handlers (for QA and Admin)
  const addUser = async (newUser: Omit<User, 'id'>): Promise<{ success: boolean; error?: string }> => {
    const id = `USR-${Date.now().toString().slice(-6)}`;
    const avatar = newUser.avatar || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150&auto=format&fit=crop&q=80';
    const userObj: User = { ...newUser, id, avatar };
    
    // Optimistically update React state, local storage, and server immediately
    setUsers((prev) => {
      const filtered = prev.filter(
        (u) => u.id !== id && u.username.toLowerCase() !== newUser.username.toLowerCase()
      );
      const nextUsers = [userObj, ...filtered];
      safeStorage.setItem(STORAGE_KEYS.USERS_LIST, JSON.stringify(nextUsers));
      callServerApi('/users', 'POST', { users: nextUsers });
      return nextUsers;
    });

    try {
      await safeSetDoc(doc(db, 'users', id), userObj);
    } catch (e: any) {
      console.warn('Firestore user sync deferred:', e);
    }
    return { success: true };
  };

  const updateUser = async (id: string, updated: Partial<User>): Promise<{ success: boolean; error?: string }> => {
    setUsers((prev) => {
      const nextUsers = prev.map((u) => (u.id === id ? { ...u, ...updated } : u));
      safeStorage.setItem(STORAGE_KEYS.USERS_LIST, JSON.stringify(nextUsers));
      callServerApi('/users', 'POST', { users: nextUsers });
      return nextUsers;
    });

    if (currentUser?.id === id) {
      setCurrentUser((prev) => (prev ? { ...prev, ...updated } : prev));
    }

    try {
      await safeSetDoc(doc(db, 'users', id), updated, { merge: true });
    } catch (e: any) {
      console.warn('Firestore user update deferred:', e);
    }
    return { success: true };
  };

  const deleteUser = async (id: string): Promise<{ success: boolean; error?: string }> => {
    if (currentUser && id === currentUser.id) {
      return { success: false, error: 'Tidak dapat menghapus akun yang sedang aktif.' };
    }

    setUsers((prev) => {
      const nextUsers = prev.filter((u) => u.id !== id);
      safeStorage.setItem(STORAGE_KEYS.USERS_LIST, JSON.stringify(nextUsers));
      callServerApi('/users', 'POST', { users: nextUsers });
      return nextUsers;
    });

    try {
      await safeDeleteDoc(doc(db, 'users', id), `users/${id}`);
    } catch (e: any) {
      console.warn('Firestore user delete deferred:', e);
    }
    return { success: true };
  };

  const resetUsersToDefault = async () => {
    setUsers(INITIAL_USERS);
    safeStorage.setItem(STORAGE_KEYS.USERS_LIST, JSON.stringify(INITIAL_USERS));
    callServerApi('/users', 'POST', { users: INITIAL_USERS });
    if (firestoreQuotaExceededGlobal) return;
    try {
      const snap = await getDocs(collection(db, 'users'));
      for (const d of snap.docs) {
        if (firestoreQuotaExceededGlobal) break;
        await safeDeleteDoc(doc(db, 'users', d.id), `users/${d.id}`);
      }
      for (const u of INITIAL_USERS) {
        if (firestoreQuotaExceededGlobal) break;
        await safeSetDoc(doc(db, 'users', u.id), u);
      }
    } catch (e) {
      console.warn('Reset to default Firestore sync deferred:', e);
    }
  };

  const bulkUsersCreate = async (newUsers: Omit<User, 'id'>[]) => {
    const createdList: User[] = newUsers.map((u, idx) => ({
      ...u,
      id: `USR-${Date.now().toString().slice(-4)}-${idx}-${Math.random().toString(36).substr(2, 4)}`,
      avatar: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150&auto=format&fit=crop&q=80',
    }));

    setUsers((prev) => {
      const userMap = new Map<string, User>();
      prev.forEach((u) => userMap.set(u.username.toLowerCase(), u));
      createdList.forEach((u) => userMap.set(u.username.toLowerCase(), u));
      const nextUsers = Array.from(userMap.values());
      safeStorage.setItem(STORAGE_KEYS.USERS_LIST, JSON.stringify(nextUsers));
      callServerApi('/users', 'POST', { users: nextUsers });
      return nextUsers;
    });

    if (!firestoreQuotaExceededGlobal && createdList.length > 0) {
      try {
        await batchSetDocs(createdList.map((u) => ({ path: 'users', id: u.id, data: u })));
      } catch (e) {
        console.warn('Bulk users create Firestore sync deferred:', e);
      }
    }
  };

  const handleBulkCreate = () => {
    const rawData = `No;Nama;NPP;USER;PASSWORD;HAK AKSES;TIM
1;EGHILIA HEAVY MOURITA;230283;230283;kualitas99;Petugas;4
2;RIZKA LAILATUL AMALIA;230284;230284;kualitas99;Quality Assurance;
3;FITRIANA KUSUMA DEWI;230287;230287;kualitas99;Petugas;4
4;RIZKI WULAN SARI;230293;230293;kualitas99;Petugas;3
5;EDHO ARSENA RONALDIPURA;230294;230294;kualitas99;Team Leader;
6;SITI NUR FIKRIYYATUL AZIZAH;230295;230295;kualitas99;Petugas;4
7;GALUH DIAN PUSPITA;230296;230296;kualitas99;Petugas;6
8;MALIK MUBAROK;230297;230297;kualitas99;Team Leader;
9;KHURIYYAH INDRASWARI UTAMI;230298;230298;kualitas99;Quality Assurance;
10;SALSABILA AULIA PUTRI;230299;230299;kualitas99;Petugas;3
11;WAHYU MUSTIKA FITRI;230300;230300;kualitas99;Team Leader;
12;NUR FITRI ANISA;230302;230302;kualitas99;Petugas;2
13;NANDA AULIA DEVIANTARI;240428;240428;kualitas99;Petugas;2
14;RAYMOND PUTRA ARISHTA;240431;240431;kualitas99;Petugas;5
15;PUTRI AMARANGGANA KUSUMANINGRUM;240429;240429;kualitas99;Petugas;4
16;RANIA AKMALIA;240430;240430;kualitas99;Petugas;3
17;SANIA ZAHRA;240432;240432;kualitas99;Petugas;4
18;APRILIA RIFKA SAVITRI;240420;240420;kualitas99;Petugas;1
19;EBIET PANCA NUGROHO PUTRA;240423;240423;kualitas99;Petugas;2
20;ZAHRAH VITA APRIANTI;240435;240435;kualitas99;Petugas;6
21;LAILA PUTRI WAHYUNI;240425;240425;kualitas99;Team Leader;
22;MARIZKA ULFA AMELIA;240426;240426;kualitas99;Petugas;1
23;AMALIA KUSUMANINGTYAS;240418;240418;kualitas99;Petugas;5
24;ANNISA CHAIRANI;240419;240419;kualitas99;Petugas;1
25;ARIESTA DAMAYANTI;240421;240421;kualitas99;Petugas;1
26;TRIAN WISJAYANTO;240433;240433;kualitas99;Petugas;4
27;MAULINA ISTIGHFAROH;240427;240427;kualitas99;Quality Assurance;
28;YULIANTI LESTARI;240434;240434;kualitas99;Petugas;2
29;JENI FOURLIAN KRISTIANI HAREFA;240424;240424;kualitas99;Petugas;2
30;RAHMANIAR ADE KHOIRUNNISA;240436;240436;kualitas99;Petugas;1
31;AFIFUDDIN YUSUF;240437;240437;kualitas99;Petugas;1
32;DIVANADIA DELLA ROSANIA;240438;240438;kualitas99;Petugas;3
33;PRIMANISA BETARI;240439;240439;kualitas99;Petugas;3
34;MARIA GITA YUDASARI;240964;240964;kualitas99;Petugas;6
35;SAFRIDA ISNA SIFA;241092;241092;kualitas99;Petugas;1
36;FARIDA WAHYU NOVITASARI;241120;241120;kualitas99;Petugas;2
37;ERIN DIAN ASTUTIK;250555;250555;kualitas99;Petugas;6
38;WINDA PANGESTU;250554;250554;kualitas99;Petugas;3
39;FARIS ABID DARMAWAN;250553;250553;kualitas99;Petugas;5
40;AGNI CAHYA PRATIWI;250552;250552;kualitas99;Petugas;5
41;ROZI RISANG PAHLAWAN;250551;250551;kualitas99;Petugas;5
42;DEAN ARISTYA VIERO;251015;251015;kualitas99;Petugas;3
43;DIFA NUR ARDYANI;251014;251014;kualitas99;Petugas;2
44;MUHAMMAD WAFIQ NAJA;251013;251013;kualitas99;Petugas;4
45;SALSABILA ASYSYIFATUL 'ULLIYA;251012;251012;kualitas99;Petugas;5
46;ZULFANI RACHMADANTI;251052;251052;kualitas99;Petugas;6
47;HASNA FARAH SALSABELLA;251053;251053;kualitas99;Petugas;6
48;RAHISNA NURFI BARIDA;251054;251054;kualitas99;Petugas;3
49;JIHAN FADILATUR ROHMAH;251055;251055;kualitas99;Petugas;2
50;DWI APRILIANA;251056;251056;kualitas99;Petugas;4
51;ADRIAN MUHAMAD FAJAR;230279;230279;kualitas99;Quality Assurance;
52;AVI AFIAN SYAH;230276;230276;kualitas99;Team Leader;
53;BUNGA RAHMAWATI;230273;230273;kualitas99;Petugas;1
54;EKA NUR MAGHFIROH;230278;230278;kualitas99;Petugas;2
55;ELLY RISKA DWI SAMGARI;230282;230282;kualitas99;Petugas;3
56;HIILFI AULIA;230272;230272;kualitas99;Petugas;3
57;MAR'ATUL SARIFAH;230270;230270;kualitas99;Petugas;6
58;MAZRO'ATUL KHASANAH;230271;230271;kualitas99;Team Leader;
59;NICKY NASTITI KARYA DEWI;230275;230275;kualitas99;Petugas;5
60;NOVA FARAH DIBA;230359;230359;kualitas99;Petugas;6
61;SALSABILA AUDREY PUSPITASARI;230277;230277;kualitas99;Petugas;5
62;SHINTA NURANI;230281;230281;kualitas99;Petugas;1
63;IKHSAN BURHANUDIN;240967;240967;kualitas99;Petugas;4
64;DANIEL EVAN WIJAYA;250550;250550;kualitas99;Petugas;1
65;HAFIDZ MUHAMMAD WILDAN;251016;251016;kualitas99;Petugas;2
66;RAFARLA MARITZA ARDYA KUSUMA;251245;251245;kualitas99;Petugas;5
67;DIAH RAHMAWATI SUKMA;251246;251246;kualitas99;Petugas;6
68;CLARA MELINDA SEKAR TANJUNG;251250;251250;kualitas99;Petugas;1
69;SHOFI MUTIARA AZMI;260074;260074;kualitas99;Petugas;2
70;LELY RAHMAWATININGRUM;260073;260073;kualitas99;Petugas;3
71;RISKA RIADANI;260374;260374;kualitas99;Petugas;1
72;ANANDA SATRIATAMA;260377;260377;kualitas99;Petugas;1
73;YUWAN PRADANA;260378;260378;kualitas99;Petugas;1
74;RHANINDRA AVIANA YUMNA SHAFIRA;260381;260381;kualitas99;Petugas;2
75;MELANI ARINA PRADITA;260382;260382;kualitas99;Petugas;2
76;ELI WULANDARI;260388;260388;kualitas99;Petugas;2
77;FRIDA ANANTA;260384;260384;kualitas99;Petugas;3
78;ANISA NUR ANDRIYANI;260385;260385;kualitas99;Petugas;3
79;MUHAMMAD A'INUL HAKIM;260390;260390;kualitas99;Petugas;3
80;NUR ARIFAH;260375;260375;kualitas99;Petugas;4
81;NOVITA WIBOWO;260379;260379;kualitas99;Petugas;4
82;DITA ANGGUN DWI PUSPITA;260383;260383;kualitas99;Petugas;4
83;RIVALDO ARYA DUTA;260391;260391;kualitas99;Petugas;4
84;ROSYIAN SALSABILA;260386;260386;kualitas99;Petugas;5
85;NAELA MUKAROMAH;260389;260389;kualitas99;Petugas;5
86;DELIA AYU RAHMAWATI;260376;260376;kualitas99;Petugas;6
87;ANINDA LATHIFFAH;260380;260380;kualitas99;Petugas;6
88;DINDA MUTIA HIDAYATI;260387;260387;kualitas99;Petugas;6
89;WIDURI PUTRI NINGSIH;260544;260544;kualitas99;Petugas;6
90;PUTRI VADIA DHAMAYANTI;260516;260516;kualitas99;Petugas;4`;
    const lines = rawData.split('\n').map((l) => l.trim()).filter(Boolean).slice(1);
    const newUsers: Omit<User, 'id'>[] = lines.map(line => {
      const [no, name, nip, username, password, roleLabel, team] = line.split(';');
      let role: UserRole = 'petugas';
      if (roleLabel === 'Quality Assurance') role = 'qa';
      else if (roleLabel === 'Team Leader') role = 'team_leader';
      
      return {
        name,
        nip,
        username,
        password,
        role,
        team: team ? `TIM ${team}` : undefined,
        email: `${username}@bpjskesehatan.go.id`
      };
    });
    bulkUsersCreate(newUsers);
  };

  const login = (usernameInput: string, passwordInput: string): { success: boolean; message?: string } => {
    const trimmedUser = usernameInput.trim().toLowerCase();
    const trimmedPass = passwordInput.trim();

    if (!trimmedUser || !trimmedPass) {
      return { success: false, message: 'Harap masukkan username atau NIP dan kata sandi.' };
    }

    const userList = users.length > 0 ? users : INITIAL_USERS;
    const found = userList.find(
      (u) =>
        u.username.toLowerCase() === trimmedUser ||
        (u.nip && u.nip.toLowerCase() === trimmedUser) ||
        (u.email && u.email.toLowerCase() === trimmedUser)
    );

    if (found) {
      const expectedPass = found.password || (found.role === 'admin' || found.role === 'pusat' ? '150bisa' : 'kualitas99');
      if (expectedPass !== trimmedPass) {
        return { success: false, message: 'Username atau kata sandi tidak sesuai. Silakan periksa kembali.' };
      }
      const expiresAt = Date.now() + MAX_SESSION_DURATION_MS;
      setSessionExpiresAt(expiresAt);
      setSessionExpiredMessage(null);
      safeSessionStorage.setItem(STORAGE_KEYS.SESSION_START, Date.now().toString());
      safeSessionStorage.setItem(STORAGE_KEYS.SESSION_EXPIRES, expiresAt.toString());
      safeSessionStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(found));
      safeStorage.removeItem(STORAGE_KEYS.USER);
      setCurrentUser(found);
      resetSamplingFilters();
      setActiveTab('dashboard');
      syncFirebaseCloudData();
      return { success: true };
    }

    if (trimmedUser === 'senada' && trimmedPass === '150bisa') {
      const adminUser: User = INITIAL_USERS[0];
      const expiresAt = Date.now() + MAX_SESSION_DURATION_MS;
      setSessionExpiresAt(expiresAt);
      setSessionExpiredMessage(null);
      safeSessionStorage.setItem(STORAGE_KEYS.SESSION_START, Date.now().toString());
      safeSessionStorage.setItem(STORAGE_KEYS.SESSION_EXPIRES, expiresAt.toString());
      safeSessionStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(adminUser));
      safeStorage.removeItem(STORAGE_KEYS.USER);
      setCurrentUser(adminUser);
      resetSamplingFilters();
      setActiveTab('dashboard');
      syncFirebaseCloudData();
      return { success: true };
    }

    return { success: false, message: 'Username atau kata sandi tidak sesuai. Silakan periksa kembali.' };
  };

  const logout = (customMessage?: string) => {
    setCurrentUser(null);
    setSessionExpiresAt(null);
    safeSessionStorage.removeItem(STORAGE_KEYS.USER);
    safeSessionStorage.removeItem(STORAGE_KEYS.SESSION_START);
    safeSessionStorage.removeItem(STORAGE_KEYS.SESSION_EXPIRES);
    safeStorage.removeItem(STORAGE_KEYS.USER);
    resetSamplingFilters();
    if (customMessage) {
      setSessionExpiredMessage(customMessage);
    }
    setActiveTab('dashboard');
  };

  const clearSessionExpiredMessage = () => {
    setSessionExpiredMessage(null);
  };

  const changePassword = (oldPass: string, newPass: string): { success: boolean; message: string } => {
    if (!currentUser) {
      return { success: false, message: 'Sesi Anda telah berakhir. Silakan login kembali.' };
    }
    const expectedPass = currentUser.password || (currentUser.role === 'admin' || currentUser.role === 'pusat' ? '150bisa' : 'kualitas99');
    if (oldPass !== expectedPass) {
      return { success: false, message: 'Password lama yang Anda masukkan tidak sesuai.' };
    }
    if (!newPass || newPass.trim().length < 6) {
      return { success: false, message: 'Password baru minimal harus terdiri dari 6 karakter.' };
    }
    if (newPass === oldPass) {
      return { success: false, message: 'Password baru tidak boleh sama persis dengan password lama.' };
    }

    updateUser(currentUser.id, { password: newPass });
    return { success: true, message: 'Password Anda berhasil diperbarui.' };
  };

  // Switch role convenience with active tab guard & session refresh
  const switchRole = (role: User['role']) => {
    const targetUser = users.find((u) => u.role === role);
    if (targetUser) {
      const expiresAt = Date.now() + MAX_SESSION_DURATION_MS;
      setSessionExpiresAt(expiresAt);
      safeSessionStorage.setItem(STORAGE_KEYS.SESSION_START, Date.now().toString());
      safeSessionStorage.setItem(STORAGE_KEYS.SESSION_EXPIRES, expiresAt.toString());
      safeSessionStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(targetUser));
      safeStorage.removeItem(STORAGE_KEYS.USER);
      setCurrentUser(targetUser);
      resetSamplingFilters();
      const roleAllowedTabs: Record<UserRole, string[]> = {
        admin: ['dashboard', 'kalibrasi', 'users-management'],
        pusat: ['dashboard', 'kalibrasi', 'indicators', 'history'],
        team_leader: ['dashboard', 'inbox-petugas', 'history'],
        petugas: ['dashboard', 'inbox-petugas', 'history'],
        qa: ['dashboard', 'sampling', 'inbox-sanggah-qa', 'history', 'kalibrasi', 'indicators', 'google-sheet'],
      };
      if (!roleAllowedTabs[role]?.includes(activeTab)) {
        setActiveTab('dashboard');
      }
    }
  };

  // Indicator Management Handlers (Tersimpan di server Firestore & persistent server DB)
  const addIndicator = async (newInd: Omit<Indicator, 'id'>): Promise<{ success: boolean; error?: string }> => {
    const id = `IND-${Date.now().toString().slice(-6)}`;
    const indObj: Indicator = { ...newInd, id };
    const current = indicators && indicators.length > 0 ? indicators : INITIAL_INDICATORS;
    const next = [...current, indObj];
    setIndicators(next);
    safeStorage.setItem(STORAGE_KEYS.INDICATORS, JSON.stringify(next));

    try {
      await callServerApi('/indicators', 'POST', { indicators: next });
    } catch (srvErr) {
      console.warn('Server add indicator error:', srvErr);
    }

    try {
      safeSetDoc(doc(db, 'indicators', id), indObj);
    } catch (e: any) {
      console.warn('Firestore addIndicator deferred:', e);
    }

    return { success: true };
  };

  const updateIndicator = async (id: string, updated: Partial<Indicator>): Promise<{ success: boolean; error?: string }> => {
    const current = indicators && indicators.length > 0 ? indicators : INITIAL_INDICATORS;
    const next = current.map((ind) => (ind.id === id ? { ...ind, ...updated } : ind));
    setIndicators(next);
    safeStorage.setItem(STORAGE_KEYS.INDICATORS, JSON.stringify(next));

    try {
      await callServerApi('/indicators', 'POST', { indicators: next });
    } catch (srvErr) {
      console.warn('Server updateIndicator error:', srvErr);
    }

    try {
      safeSetDoc(doc(db, 'indicators', id), { ...updated, id }, { merge: true });
    } catch (e: any) {
      console.warn('Firestore updateIndicator deferred:', e);
    }

    return { success: true };
  };

  const updateMultipleIndicators = async (
    updates: { id: string; bobot?: number; nama?: string; deskripsi?: string; nomorSOP?: number; pilihanNilai?: IndicatorNilaiOption[] }[]
  ): Promise<{ success: boolean; error?: string }> => {
    const updateMap = new Map(updates.map((u) => [u.id, u]));
    const current = indicators && indicators.length > 0 ? indicators : INITIAL_INDICATORS;
    const next = current.map((ind) => {
      const u = updateMap.get(ind.id);
      return u ? { ...ind, ...u } : ind;
    });
    setIndicators(next);
    safeStorage.setItem(STORAGE_KEYS.INDICATORS, JSON.stringify(next));

    try {
      await callServerApi('/indicators', 'POST', { indicators: next });
    } catch (srvErr) {
      console.warn('Server updateMultipleIndicators error:', srvErr);
    }

    if (!firestoreQuotaExceededGlobal && updates.length > 0) {
      try {
        await batchSetDocs(
          updates.map((u) => ({ path: 'indicators', id: u.id, data: u })),
          true
        );
      } catch (e: any) {
        console.warn('Firestore updateMultipleIndicators deferred:', e);
      }
    }

    return { success: true };
  };

  const updateAllIndicatorsNilaiPercentages = async (
    percentages: Record<IndicatorNilaiKey, number>,
    targetIndicatorIds?: string[]
  ): Promise<{ success: boolean; error?: string }> => {
    const isTargeted = Array.isArray(targetIndicatorIds) && targetIndicatorIds.length > 0;
    
    const currentList = indicators && indicators.length > 0 ? indicators : INITIAL_INDICATORS;
    const updatedList: Indicator[] = currentList.map((ind) => {
      if (isTargeted && !targetIndicatorIds.includes(ind.id)) {
        return ind;
      }

      const existingPilihan =
        ind.pilihanNilai && ind.pilihanNilai.length > 0
          ? ind.pilihanNilai
          : DEFAULT_NILAI_OPTIONS;

      const updatedPilihan = existingPilihan.map((opt) => {
        const customVal = percentages[opt.nilai];
        const newPct =
          typeof customVal === 'number' && !isNaN(customVal)
            ? Math.max(0, Math.min(100, Math.round(customVal)))
            : getOptionPercentage(opt);
        return {
          ...opt,
          persentase: newPct,
        };
      });

      return {
        ...ind,
        pilihanNilai: updatedPilihan,
      };
    });

    setIndicators(updatedList);
    safeStorage.setItem(STORAGE_KEYS.INDICATORS, JSON.stringify(updatedList));

    try {
      await callServerApi('/indicators', 'POST', { indicators: updatedList });
    } catch (srvErr) {
      console.warn('Server update indicators error:', srvErr);
    }

    // Deferred background batch sync to Firestore
    if (!firestoreQuotaExceededGlobal) {
      const targetUpdates = updatedList.filter((ind) => !isTargeted || targetIndicatorIds.includes(ind.id));
      batchSetDocs(
        targetUpdates.map((ind) => ({
          path: 'indicators',
          id: ind.id,
          data: { pilihanNilai: ind.pilihanNilai },
        })),
        true
      ).catch((e: any) => {
        console.warn('updateAllIndicatorsNilaiPercentages Firestore deferred:', e);
      });
    }

    return { success: true };
  };

  const applyStandardSopWeights = async (): Promise<{ success: boolean; error?: string }> => {
    // Standar Resmi SOP BPJS Kesehatan:
    // 1. Salam Pembuka 5%
    // 2. Menyapa Peserta 5%
    // 14. Pemilihan Topik Masalah 10%
    // 15. Analisis 15%
    // 16. Akurasi Informasi 20%
    // 17. Edukasi Tambahan 5%
    // 18. Kesesuaian Tindak Lanjut 10%
    // 19. Pemilihan Kata Dan Bahasa 10%
    // 20. Kemampuan Presentasi 10%
    // 21. Edukasi Rating 5%
    // 22. Salam Penutup 5%
    const standardMap: Record<string, { nomorSOP: number; bobot: number }> = {
      'salam pembuka': { nomorSOP: 1, bobot: 5 },
      'menyapa peserta': { nomorSOP: 2, bobot: 5 },
      'pemilihan topik masalah': { nomorSOP: 14, bobot: 10 },
      'analisis': { nomorSOP: 15, bobot: 15 },
      'anaisis': { nomorSOP: 15, bobot: 15 },
      'akurasi informasi': { nomorSOP: 16, bobot: 20 },
      'edukasi tambahan': { nomorSOP: 17, bobot: 5 },
      'kesesuaian tindak lanjut': { nomorSOP: 18, bobot: 10 },
      'pemilihan kata dan bahasa': { nomorSOP: 19, bobot: 10 },
      'kemampuan presentasi': { nomorSOP: 20, bobot: 10 },
      'edukasi rating': { nomorSOP: 21, bobot: 5 },
      'salam penutup': { nomorSOP: 22, bobot: 5 },
    };

    const updated = indicators.map((ind, idx) => {
      const match = standardMap[ind.nama.trim().toLowerCase()] ||
                    INITIAL_INDICATORS.find((d) => d.id === ind.id) ||
                    INITIAL_INDICATORS[idx];
      if (match) {
        return {
          ...ind,
          nomorSOP: match.nomorSOP,
          bobot: match.bobot,
        };
      }
      return ind;
    });

    setIndicators(updated);
    safeStorage.setItem(STORAGE_KEYS.INDICATORS, JSON.stringify(updated));
    callServerApi('/indicators', 'POST', { indicators: updated });

    if (!firestoreQuotaExceededGlobal) {
      try {
        await batchSetDocs(
          updated.map((ind) => ({
            path: 'indicators',
            id: ind.id,
            data: { bobot: ind.bobot, nomorSOP: ind.nomorSOP },
          })),
          true
        );
      } catch (e: any) {
        console.warn('applyStandardSopWeights deferred:', e);
      }
    }
    return { success: true };
  };

  const deleteIndicator = async (id: string): Promise<{ success: boolean; error?: string }> => {
    if (!id) return { success: false, error: 'ID indikator tidak valid' };

    const targetInd = indicators.find((i) => i.id === id);
    const next = indicators.filter((ind) => ind.id !== id);
    setIndicators(next);
    safeStorage.setItem(STORAGE_KEYS.INDICATORS, JSON.stringify(next));

    try {
      await callServerApi('/indicators', 'POST', { indicators: next });
    } catch (srvErr) {
      console.warn('Server delete indicator error:', srvErr);
    }

    if (firestoreQuotaExceededGlobal) {
      return { success: true };
    }

    try {
      await safeDeleteDoc(doc(db, 'indicators', toSafeDocId(id)), `indicators/${id}`);
      const snap = await getDocs(collection(db, 'indicators'));
      for (const d of snap.docs) {
        if (firestoreQuotaExceededGlobal) break;
        const dData = d.data();
        if (d.id === id || dData.id === id || (targetInd && dData.nama === targetInd.nama)) {
          await safeDeleteDoc(d.ref, `indicators/${d.id}`);
        }
      }
      return { success: true };
    } catch (e: any) {
      console.warn('Firestore deleteIndicator error:', e);
      return { success: false, error: e?.message || 'Gagal menghapus indikator di server' };
    }
  };

  const resetIndicators = async (): Promise<{ success: boolean; error?: string }> => {
    setIndicators(INITIAL_INDICATORS);
    safeStorage.setItem(STORAGE_KEYS.INDICATORS, JSON.stringify(INITIAL_INDICATORS));
    callServerApi('/reset-indicators', 'POST', {});
    if (firestoreQuotaExceededGlobal) {
      return { success: true };
    }
    try {
      const snap = await getDocs(collection(db, 'indicators'));
      const batch = writeBatch(db);
      for (const d of snap.docs) {
        batch.delete(d.ref);
      }
      for (const ind of INITIAL_INDICATORS) {
        const ref = doc(db, 'indicators', ind.id);
        batch.set(ref, cleanFirestoreData(ind));
      }
      await runFirestoreWriteWithTimeout(batch.commit(), 8000);
      return { success: true };
    } catch (e: any) {
      if (isQuotaError(e)) {
        notifyQuotaExceeded(true);
        return { success: true };
      }
      console.warn('Reset indicators Firestore deferred:', e);
      await batchSetDocs(INITIAL_INDICATORS.map((ind) => ({ path: 'indicators', id: ind.id, data: ind })));
      return { success: true };
    }
  };

  // Google Sheet & CSV/Excel Sync Handlers
  const syncGoogleSheet = async (
    customUrl?: string,
    mode: 'use_data' | 'append_data' = 'use_data',
    onProgress?: (percent: number, stepText: string) => void
  ): Promise<{ success: boolean; message: string; count?: number; error?: string }> => {
    const targetUrl = customUrl || sheetConfig.url || '';
    if (!targetUrl || !targetUrl.trim()) {
      return { success: false, message: 'URL Google Sheet tidak boleh kosong' };
    }

    setSheetConfig((prev) => ({ ...prev, status: 'syncing', errorMessage: undefined }));
    onProgress?.(20, 'Menghubungkan ke Google Sheet...');

    try {
      onProgress?.(35, 'Mengunduh data spreadsheet...');
      const rawData = await fetchRemoteSheetData(targetUrl, onProgress);

      onProgress?.(65, 'Menganalisis baris data & memetakan kolom standar tanpa gap...');

      const parsed = await parseCSV(rawData);
      if (parsed.data.length === 0) {
        throw new Error(
          'Tidak ada baris data tiket valid yang dapat diimpor dari tautan tersebut. Pastikan berkas memiliki header kolom atau data tiket.'
        );
      }

      onProgress?.(80, `Memproses ${parsed.data.length} tiket & menyiapkan penyimpanan Firebase...`);

      // 1. Authoritative Merge & Local State Update
      const merged = mergeTicketsList(tickets, parsed.data, evaluations, mode);
      const dates = merged.nextTickets.map((t: Ticket) => t.tanggalTiket).filter(Boolean).sort();
      const minDate = dates[0] || '';
      const maxDate = dates[dates.length - 1] || '';
      const computedDateRange = minDate && maxDate ? (minDate === maxDate ? minDate : `${minDate} s.d. ${maxDate}`) : 'Semua Periode';

      const now = formatJakartaTime(new Date());
      const syncRevision = Date.now();
      safeStorage.setItem(STORAGE_KEYS.SYNC_REV, String(syncRevision));
      lastFirebaseRevisionRef.current = syncRevision;
      hasFirebaseTicketsHydratedRef.current = true;

      const newConfig: GoogleSheetConfig = {
        ...latestSheetConfigRef.current,
        url: targetUrl,
        lastSyncedAt: now,
        autoSync: true,
        totalSyncedRows: merged.totalCount,
        totalEvaluations: latestEvaluationsRef.current.length,
        totalCalibrations: latestCalibrationsRef.current.length,
        status: 'success',
        errorMessage: undefined,
        dateRange: computedDateRange,
        syncMode: mode,
        syncRevision,
        syncedBy: currentUser?.name || currentUser?.username || 'QA',
      };

      latestTicketsRef.current = merged.nextTickets;
      setTickets(merged.nextTickets);
      safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(merged.nextTickets));
      latestSheetConfigRef.current = newConfig;
      setSheetConfig(newConfig);
      setFilters((prev) => ({ ...prev, periode: 'all' }));
      safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(newConfig));

      // 2. Save to Firebase Firestore FIRST (chunk-safe for unlimited rows)
      onProgress?.(90, 'Menyimpan data tiket ke database...');
      const firebaseTicketRes = await saveTicketsToFirestore(merged.nextTickets, now, syncRevision);
      const firebaseCfgRes = await safeSetDoc(doc(db, 'config', 'sheetConfig'), newConfig);

      const savedViaLocalFallback =
        Boolean(firebaseTicketRes.quotaExceeded || firebaseCfgRes.quotaExceeded || firestoreQuotaExceededGlobal);

      if ((!firebaseTicketRes.success || !firebaseCfgRes.success) && !savedViaLocalFallback) {
        const fbErr = firebaseTicketRes.error || firebaseCfgRes.error || 'Gagal menyimpan ke database Firebase Firestore.';
        setIsFirebaseConnected(false);
        setFirebaseError(fbErr);
        throw new Error(`Data berhasil diambil dari Google Sheet (${merged.totalCount} baris), namun gagal tersimpan ke Firebase: ${fbErr}`);
      }

      if (!savedViaLocalFallback) {
        setIsFirebaseConnected(true);
        setFirebaseError(null);
      }

      // 3. Mirror full state to local Express server DB (essential for local/multi-device fallback & SSE)
      onProgress?.(96, 'Menyelaraskan status sinkronisasi lintas perangkat...');
      await callServerApi('/sync-state', 'POST', {
        state: {
          tickets: merged.nextTickets,
          sheetConfig: newConfig,
        },
      });

      onProgress?.(
        100,
        savedViaLocalFallback
          ? `Sinkronisasi selesai (${merged.totalCount} tiket tersimpan di penyimpanan lokal & server karena kuota Firebase tercapai).`
          : `Sinkronisasi selesai! ${merged.totalCount} data tersimpan di database Firebase dan langsung dapat diakses perangkat serta IP lain.`
      );
      return {
        success: true,
        message: savedViaLocalFallback
          ? `Sinkronisasi berhasil (${merged.totalCount} tiket, ${merged.addedCount} tiket baru). Tersimpan aman di Mode Lokal & Server karena kuota harian tulis Firebase tercapai.`
          : mode === 'use_data'
          ? `Sinkronisasi berhasil. ${merged.totalCount} data tiket tersimpan di database Firebase (${merged.addedCount} pembaruan) dan langsung dapat diakses oleh perangkat serta IP lain.`
          : `Penambahan data berhasil. ${merged.addedCount} tiket baru tersimpan di database Firebase (total ${merged.totalCount} tiket) dan siap diakses lintas perangkat.`,
        count: merged.totalCount,
      };
    } catch (err: any) {
      const errorMsg = err?.message || 'Terjadi kesalahan jaringan saat sinkronisasi.';
      setSheetConfig((prev) => ({
        ...prev,
        status: 'error',
        errorMessage: errorMsg,
      }));
      return { success: false, message: errorMsg, error: errorMsg };
    }
  };

  const importExcelFile = async (
    file: File,
    onProgress?: (percent: number, stepText: string) => void
  ): Promise<{ success: boolean; message: string; count?: number; error?: string }> => {
    setSheetConfig((prev) => ({ ...prev, status: 'syncing', errorMessage: undefined }));

    try {
      const parsed = await parseExcelFile(file, onProgress);
      if (parsed.data.length === 0) {
        throw new Error('Tidak ditemukan data baris tiket yang valid dalam berkas Excel ini.');
      }

      onProgress?.(82, `Memproses ${parsed.data.length} tiket & menyiapkan penyimpanan Firebase...`);

      // 1. Authoritative Merge & Local State Update
      const merged = mergeTicketsList(tickets, parsed.data, evaluations, 'use_data');
      const dates = merged.nextTickets.map((t: Ticket) => t.tanggalTiket).filter(Boolean).sort();
      const minDate = dates[0] || '';
      const maxDate = dates[dates.length - 1] || '';
      const computedDateRange = minDate && maxDate ? (minDate === maxDate ? minDate : `${minDate} s.d. ${maxDate}`) : 'Semua Periode';

      const now = formatJakartaTime(new Date());
      const syncRevision = Date.now();
      safeStorage.setItem(STORAGE_KEYS.SYNC_REV, String(syncRevision));
      lastFirebaseRevisionRef.current = syncRevision;
      hasFirebaseTicketsHydratedRef.current = true;

      const newConfig: GoogleSheetConfig = {
        ...latestSheetConfigRef.current,
        url: `Berkas Excel: ${file.name}`,
        lastSyncedAt: now,
        autoSync: false,
        totalSyncedRows: merged.totalCount,
        totalEvaluations: latestEvaluationsRef.current.length,
        totalCalibrations: latestCalibrationsRef.current.length,
        status: 'success',
        errorMessage: undefined,
        dateRange: computedDateRange,
        syncMode: 'use_data',
        syncRevision,
        syncedBy: currentUser?.name || currentUser?.username || 'QA',
      };

      latestTicketsRef.current = merged.nextTickets;
      setTickets(merged.nextTickets);
      safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(merged.nextTickets));
      latestSheetConfigRef.current = newConfig;
      setSheetConfig(newConfig);
      setFilters((prev) => ({ ...prev, periode: 'all' }));
      safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(newConfig));

      // 2. Save to Firebase Firestore FIRST (chunk-safe)
      onProgress?.(92, 'Menyimpan data tiket ke database...');
      const firebaseTicketRes = await saveTicketsToFirestore(merged.nextTickets, now, syncRevision);
      const firebaseCfgRes = await safeSetDoc(doc(db, 'config', 'sheetConfig'), newConfig);

      const savedViaLocalFallback =
        Boolean(firebaseTicketRes.quotaExceeded || firebaseCfgRes.quotaExceeded || firestoreQuotaExceededGlobal);

      if ((!firebaseTicketRes.success || !firebaseCfgRes.success) && !savedViaLocalFallback) {
        const fbErr = firebaseTicketRes.error || firebaseCfgRes.error || 'Gagal menyimpan ke database Firebase Firestore.';
        setIsFirebaseConnected(false);
        setFirebaseError(fbErr);
        throw new Error(`Data berhasil dibaca dari Excel (${merged.totalCount} baris), namun gagal tersimpan ke Firebase: ${fbErr}`);
      }

      if (!savedViaLocalFallback) {
        setIsFirebaseConnected(true);
        setFirebaseError(null);
      }

      // 3. Mirror full state to local server DB if available
      await callServerApi('/sync-state', 'POST', {
        state: {
          tickets: merged.nextTickets,
          sheetConfig: newConfig,
        },
      });

      onProgress?.(
        100,
        savedViaLocalFallback
          ? `Impor selesai! ${merged.totalCount} data tersimpan di Mode Lokal & Server.`
          : `Impor selesai! ${merged.totalCount} data tersimpan di database Firebase.`
      );

      return {
        success: true,
        message: savedViaLocalFallback
          ? `Impor Excel berhasil (${merged.addedCount} data baru) dan tersimpan di Mode Lokal & Server karena kuota harian Firebase tercapai.`
          : `Impor Excel berhasil (${merged.addedCount} data baru) dan otomatis tersimpan ke database Firebase agar dapat diakses dari IP/perangkat lain.`,
        count: merged.totalCount,
      };
    } catch (err: any) {
      const errorMsg = err?.message || 'Gagal memproses berkas Excel.';
      setSheetConfig((prev) => ({
        ...prev,
        status: 'error',
        errorMessage: errorMsg,
      }));
      return { success: false, message: errorMsg, error: errorMsg };
    }
  };

  const loadSampleSheetData = async (
    onProgress?: (percent: number, stepText: string) => void
  ): Promise<{ success: boolean; message: string; count: number }> => {
    onProgress?.(25, 'Menyiapkan dataset simulasi BPJS Kesehatan...');

    const sampleCSV = generateSampleGoogleSheetCSV();
    const parsed = await parseCSV(sampleCSV);

    onProgress?.(70, 'Memuat tiket ke aplikasi...');

    // 1. Authoritative Merge & Local State Update
    const merged = mergeTicketsList(tickets, parsed.data, evaluations, 'use_data');
    const dates = merged.nextTickets.map((t: Ticket) => t.tanggalTiket).filter(Boolean).sort();
    const minDate = dates[0] || '';
    const maxDate = dates[dates.length - 1] || '';
    const computedDateRange = minDate && maxDate ? (minDate === maxDate ? minDate : `${minDate} s.d. ${maxDate}`) : 'Semua Periode';

    const now = formatJakartaTime(new Date());
    const syncRevision = Date.now();
    safeStorage.setItem(STORAGE_KEYS.SYNC_REV, String(syncRevision));
    lastFirebaseRevisionRef.current = syncRevision;
    hasFirebaseTicketsHydratedRef.current = true;

    const newConfig: GoogleSheetConfig = {
      ...latestSheetConfigRef.current,
      url: 'Simulasi Dataset Resmi BPJS',
      lastSyncedAt: now,
      autoSync: false,
      totalSyncedRows: merged.totalCount,
      totalEvaluations: latestEvaluationsRef.current.length,
      totalCalibrations: latestCalibrationsRef.current.length,
      status: 'success',
      errorMessage: undefined,
      dateRange: computedDateRange,
      syncMode: 'use_data',
      syncRevision,
      syncedBy: currentUser?.name || currentUser?.username || 'QA',
    };

    latestTicketsRef.current = merged.nextTickets;
    setTickets(merged.nextTickets);
    safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(merged.nextTickets));
    latestSheetConfigRef.current = newConfig;
    setSheetConfig(newConfig);
    setFilters((prev) => ({ ...prev, periode: 'all' }));
    safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(newConfig));

    onProgress?.(88, 'Menyimpan dataset ke database...');
    const firebaseTicketRes = await saveTicketsToFirestore(merged.nextTickets, now, syncRevision);
    const firebaseCfgRes = await safeSetDoc(doc(db, 'config', 'sheetConfig'), newConfig);

    const savedViaLocalFallback =
      Boolean(firebaseTicketRes.quotaExceeded || firebaseCfgRes.quotaExceeded || firestoreQuotaExceededGlobal);

    if ((!firebaseTicketRes.success || !firebaseCfgRes.success) && !savedViaLocalFallback) {
      const fbErr = firebaseTicketRes.error || firebaseCfgRes.error || 'Gagal menyimpan ke database Firebase Firestore.';
      setIsFirebaseConnected(false);
      setFirebaseError(fbErr);
      return {
        success: false,
        message: `Dataset contoh gagal disimpan ke database Firebase: ${fbErr}`,
        count: 0,
      };
    }

    if (!savedViaLocalFallback) {
      setIsFirebaseConnected(true);
      setFirebaseError(null);
    }

    await callServerApi('/sync-state', 'POST', {
      state: {
        tickets: merged.nextTickets,
        sheetConfig: newConfig,
      },
    });

    onProgress?.(
      100,
      savedViaLocalFallback
        ? `Dataset sampel berhasil dimuat (${merged.totalCount} tiket aktif di Mode Lokal & Server).`
        : `Dataset sampel berhasil dimuat dan disimpan ke database Firebase (${merged.totalCount} tiket aktif).`
    );

    return {
      success: true,
      message: savedViaLocalFallback
        ? `Berhasil memuat dataset simulasi resmi BPJS (${merged.totalCount} tiket aktif) di Mode Lokal & Server.`
        : `Berhasil memuat dataset simulasi resmi BPJS (${merged.totalCount} tiket aktif) ke database Firebase untuk akses lintas perangkat.`,
      count: merged.totalCount,
    };
  };

  const clearSyncedData = async (
    scope: 'unsampled_only' | 'all_synced' = 'all_synced'
  ): Promise<{ success: boolean; deletedCount: number; remainingCount: number; message: string }> => {
    try {
      const previousCount = tickets.length;
      let nextTickets: Ticket[] = [];

      if (scope === 'unsampled_only') {
        const evalTicketSet = new Set(
          evaluations.map((e) => String(e.nomorTiket || '').trim()).filter(Boolean)
        );
        nextTickets = tickets.filter(
          (t) => Boolean(t.sampled) || evalTicketSet.has(String(t.nomorTiket || '').trim())
        );
      }

      const deletedCount = Math.max(0, previousCount - nextTickets.length);
      const syncRevision = Date.now();
      const now = formatJakartaTime(new Date());
      safeStorage.setItem(STORAGE_KEYS.SYNC_REV, String(syncRevision));
      lastFirebaseRevisionRef.current = syncRevision;
      hasFirebaseTicketsHydratedRef.current = true;

      let nextConfig: GoogleSheetConfig;
      if (nextTickets.length === 0) {
        nextConfig = {
          url: null,
          autoSync: false,
          totalSyncedRows: 0,
          totalEvaluations: latestEvaluationsRef.current.length,
          totalCalibrations: latestCalibrationsRef.current.length,
          status: 'cleared',
          syncRevision,
          syncedBy: currentUser?.name || currentUser?.username || 'QA',
        };
      } else {
        const dates = nextTickets.map((t) => t.tanggalTiket).filter(Boolean).sort();
        const minDate = dates[0] || '';
        const maxDate = dates[dates.length - 1] || '';
        const computedDateRange =
          minDate && maxDate ? (minDate === maxDate ? minDate : `${minDate} s.d. ${maxDate}`) : undefined;
        nextConfig = {
          ...sheetConfig,
          totalSyncedRows: nextTickets.length,
          totalEvaluations: latestEvaluationsRef.current.length,
          totalCalibrations: latestCalibrationsRef.current.length,
          dateRange: computedDateRange,
          status: 'cleared',
          syncRevision,
          syncedBy: currentUser?.name || currentUser?.username || 'QA',
        };
      }

      latestTicketsRef.current = nextTickets;
      setTickets(nextTickets);
      safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(nextTickets));
      latestSheetConfigRef.current = nextConfig;
      setSheetConfig(nextConfig);
      safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(nextConfig));

      // Sinkronkan pembaruan penghapusan ke database Firebase Firestore (atau fallback lokal/server saat kuota habis)
      const fbTicketRes = await saveTicketsToFirestore(nextTickets, now, syncRevision);
      const fbCfgRes = await safeSetDoc(doc(db, 'config', 'sheetConfig'), nextConfig);
      const savedViaLocalFallback =
        Boolean(fbTicketRes.quotaExceeded || fbCfgRes.quotaExceeded || firestoreQuotaExceededGlobal);

      if ((!fbTicketRes.success || !fbCfgRes.success) && !savedViaLocalFallback) {
        const fbErr = fbTicketRes.error || fbCfgRes.error || 'Gagal memperbarui penghapusan di Firebase Firestore.';
        setIsFirebaseConnected(false);
        setFirebaseError(fbErr);
        return {
          success: false,
          deletedCount: 0,
          remainingCount: nextTickets.length,
          message: `Gagal menghapus data di database Firebase: ${fbErr}`,
        };
      }

      if (!savedViaLocalFallback) {
        setIsFirebaseConnected(true);
        setFirebaseError(null);
      }

      let serverMessage: string | undefined;
      try {
        const serverRes = await callServerApi('/clear-synced-tickets', 'POST', { scope });
        if (serverRes && serverRes.success && serverRes.db) {
          serverMessage = serverRes.message;
        }
        await callServerApi('/sync-state', 'POST', {
          state: {
            tickets: nextTickets,
            sheetConfig: nextConfig,
          },
        });
      } catch (srvErr) {
        console.warn('Server clear-synced notice (offline/Netlify mode):', srvErr);
      }

      const baseMessage =
        serverMessage ||
        (nextTickets.length === 0
          ? `Berhasil menghapus ${deletedCount} data tiket hasil sinkronisasi dan mereset status sinkron di server Firebase.`
          : `Berhasil menghapus ${deletedCount} tiket yang belum disampling (${nextTickets.length} tiket yang sudah disampling tetap dipertahankan).`);

      return {
        success: true,
        deletedCount,
        remainingCount: nextTickets.length,
        message: baseMessage,
      };
    } catch (err: any) {
      return {
        success: false,
        deletedCount: 0,
        remainingCount: tickets.length,
        message: err?.message || 'Gagal menghapus data sinkronisasi.',
      };
    }
  };

  const importCSVText = async (
    csvText: string,
    onProgress?: (percent: number, stepText: string) => void
  ): Promise<{ success: boolean; count: number; error?: string }> => {
    try {
      onProgress?.(30, 'Menganalisis teks CSV & mendeteksi pemisah...');
      const parsed = await parseCSV(csvText);
      if (parsed.data.length === 0) {
        return { success: false, count: 0, error: 'Format CSV tidak valid atau baris kosong.' };
      }
      onProgress?.(75, `Memvalidasi ${parsed.data.length} baris tiket & memuat ke aplikasi...`);

      // 1. Authoritative Merge & Local State Update
      const merged = mergeTicketsList(tickets, parsed.data, evaluations, 'append_data');
      const now = formatJakartaTime(new Date());
      const syncRevision = Date.now();
      safeStorage.setItem(STORAGE_KEYS.SYNC_REV, String(syncRevision));
      lastFirebaseRevisionRef.current = syncRevision;
      hasFirebaseTicketsHydratedRef.current = true;

      latestTicketsRef.current = merged.nextTickets;
      setTickets(merged.nextTickets);
      safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(merged.nextTickets));

      // 2. Sync to Firebase Firestore (chunk-safe) & Backend Server
      const fbRes = await saveTicketsToFirestore(merged.nextTickets, now, syncRevision);
      const savedViaLocalFallback = Boolean(fbRes.quotaExceeded || firestoreQuotaExceededGlobal);
      if (!fbRes.success && !savedViaLocalFallback) {
        return { success: false, count: 0, error: fbRes.error || 'Gagal menyimpan CSV ke Firebase Firestore.' };
      }

      await callServerApi('/sync-state', 'POST', {
        state: { tickets: merged.nextTickets },
      });

      onProgress?.(100, `Berhasil mengimpor ${merged.addedCount} tiket baru (Total: ${merged.totalCount} tiket).`);
      return { success: true, count: merged.totalCount };
    } catch (e: any) {
      return { success: false, count: 0, error: e?.message || 'Gagal memproses data CSV' };
    }
  };

  // AI Automated Evaluation Caller
  const evaluateTicketWithAI = async (ticket: Ticket) => {
    try {
      const res = await fetch('/api/evaluate-sample', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticket,
          indicators,
        }),
      });

      const rawText = await res.text();
      let json: any = null;
      if (rawText && rawText.trim()) {
        try {
          json = JSON.parse(rawText);
        } catch {
          json = null;
        }
      }

      if (!res.ok || !json?.success) {
        throw new Error(json?.error || `Gagal melakukan penilaian otomatis AI (Status: ${res.status})`);
      }

      return {
        success: true,
        scores: json.scores as IndicatorScore[],
        totalScore: json.totalScore as number,
        aiAnalysis: json.aiAnalysis,
        isAi: json.isAi,
      };
    } catch (err: any) {
      console.error('AI Eval Error:', err);
      const fallbackScores: IndicatorScore[] = indicators.map((ind) => ({
        indicatorId: ind.id,
        score: 82,
        notes: `Penilaian standar indikator ${ind.nama}`,
      }));
      return {
        success: true,
        scores: fallbackScores,
        totalScore: 82,
        aiAnalysis: {
          ringkasan: 'Penilaian standar sistem berdasarkan kriteria responsifitas.',
          kelebihan: ['Penyampaian sopan dan jelas'],
          kekurangan: ['Perlu penegasan kembali batas waktu tindak lanjut'],
          saran: 'Lengkapi dengan nomor kanal layanan resmi.',
        },
        isAi: false,
        error: err?.message,
      };
    }
  };

  // Create Sampling by QA
  const createSamplingEvaluation = ({
    ticket,
    scores,
    catatanAwalQA,
    isAiEvaluated = false,
    aiAnalysis,
  }: {
    ticket: Ticket;
    scores: IndicatorScore[];
    catatanAwalQA: string;
    isAiEvaluated?: boolean;
    aiAnalysis?: SamplingEvaluation['aiAnalysis'];
  }): SamplingEvaluation => {
    const normalizedTicketNo = (ticket.nomorTiket || '').trim().toLowerCase();
    const existingEval = evaluations.find(
      (e) => (e.nomorTiket || e.ticket?.nomorTiket || '').trim().toLowerCase() === normalizedTicketNo
    );
    if (existingEval) {
      setTickets((prev) =>
        prev.map((t) =>
          (t.nomorTiket || '').trim().toLowerCase() === normalizedTicketNo
            ? { ...t, sampled: true, samplingId: existingEval.id }
            : t
        )
      );
      return existingEval;
    }

    const totalBobot = indicators.reduce((acc, i) => acc + (Number(i.bobot) || 0), 0) || 100;
    const weightedSum = scores.reduce((acc, s) => {
      const ind = indicators.find((i) => i.id === s.indicatorId);
      return acc + (s.score * (ind?.bobot || 0));
    }, 0);
    const nilaiAwal = Math.round((weightedSum / totalBobot) * 10) / 10;

    const nowMs = Date.now();
    const samplingId = `SMP-${nowMs}`;
    const nowStr = formatJakartaTime(new Date(nowMs), 'datetime');

    // Resolve petugas team from users list
    const petugasObj = users.find(
      (u) => u.name.trim().toLowerCase() === ticket.namaPetugas.trim().toLowerCase()
    );
    const petugasTeam = formatTeamLabel(petugasObj?.team) || 'TIM 1';

    const newEvaluation: SamplingEvaluation = {
      id: samplingId,
      nomorTiket: ticket.nomorTiket,
      ticket: { ...ticket, sampled: true, samplingId },
      qaId: currentUser?.id || '',
      qaName: currentUser?.name || '',
      petugasTeam,
      tanggalSampling: nowStr.slice(0, 10),
      sampledAt: nowStr,
      sampledAtMs: nowMs,
      scores,
      nilaiAwal,
      catatanAwalQA,
      isAiEvaluated,
      aiAnalysis,
      status: 'MENUNGGU_REVIEW_PETUGAS',
      nilaiFinal: nilaiAwal,
      isCalibrated: false,
      history: [
        {
          timestamp: nowStr,
          actor: currentUser?.name || '',
          role: 'Quality Assurance',
          action: 'Sampling jawaban dan penilaian awal',
          note: `Nilai Awal QA: ${nilaiAwal}. Hasil diteruskan ke Petugas (${ticket.namaPetugas}) dan Team Leader (${petugasTeam}).`,
        },
      ],
    };

    const nextTickets = tickets.map((t) =>
      String(t.nomorTiket || '').trim().toLowerCase() === normalizedTicketNo
        ? { ...t, sampled: true, samplingId }
        : t
    );
    const nextEvaluations = sortEvaluationsBySamplingDateDesc([newEvaluation, ...evaluations]);

    latestTicketsRef.current = nextTickets;
    latestEvaluationsRef.current = nextEvaluations;
    setTickets(nextTickets);
    setEvaluations(nextEvaluations);
    safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(nextTickets));
    safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(nextEvaluations));

    const evalSyncRev = Date.now();
    const updatedCfg: GoogleSheetConfig = {
      ...latestSheetConfigRef.current,
      totalSyncedRows: nextTickets.length,
      totalEvaluations: nextEvaluations.length,
      totalCalibrations: latestCalibrationsRef.current.length,
      syncRevision: evalSyncRev,
    };
    latestSheetConfigRef.current = updatedCfg;
    setSheetConfig(updatedCfg);
    safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(updatedCfg));
    lastFirebaseRevisionRef.current = evalSyncRev;

    if (firestoreQuotaExceededGlobal) {
      recordLocalEvalUpsert(newEvaluation);
    }

    callServerApi('/evaluation', 'POST', { evaluation: newEvaluation }).then((srvRes) => {
      if (!srvRes) {
        recordLocalEvalUpsert(newEvaluation);
      }
    });

    // Write only the single evaluation document (skip rewriting sheetConfig & ticket_chunks to save write units)
    if (!firestoreQuotaExceededGlobal) {
      safeSetDoc(doc(db, 'evaluations', toSafeDocId(newEvaluation.id)), newEvaluation).then((res) => {
        if (res.quotaExceeded || firestoreQuotaExceededGlobal) {
          recordLocalEvalUpsert(newEvaluation);
          callServerApi('/merge-local', 'POST', { evaluations: [newEvaluation] });
        }
      });
    }

    return newEvaluation;
  };

  const deleteEvaluationsByPeriod = async (period: string) => {
    try {
      let toDelete: SamplingEvaluation[] = [];
      if (period === 'all') {
        toDelete = evaluations;
      } else {
        toDelete = evaluations.filter((e) => e.tanggalSampling && e.tanggalSampling.startsWith(period));
      }

      if (toDelete.length === 0) {
        return { success: false, message: 'Tidak ada data evaluasi pada periode tersebut.', count: 0 };
      }

      const ticketNumbersToReset = new Set(toDelete.map((e) => e.nomorTiket));
      const deleteIds = new Set(toDelete.map((e) => e.id));
      const remainingEvaluations = evaluations.filter((e) => !deleteIds.has(e.id));
      const remainingTickets = tickets.map((t) => {
        if (ticketNumbersToReset.has(t.nomorTiket)) {
          return { ...t, sampled: false, samplingId: undefined };
        }
        return t;
      });

      latestEvaluationsRef.current = remainingEvaluations;
      latestTicketsRef.current = remainingTickets;
      setEvaluations(remainingEvaluations);
      setTickets(remainingTickets);

      const deleteRev = Date.now();
      const updatedCfg: GoogleSheetConfig = {
        ...latestSheetConfigRef.current,
        totalSyncedRows: remainingTickets.length,
        totalEvaluations: remainingEvaluations.length,
        totalCalibrations: latestCalibrationsRef.current.length,
        syncRevision: deleteRev,
      };
      latestSheetConfigRef.current = updatedCfg;
      setSheetConfig(updatedCfg);
      lastFirebaseRevisionRef.current = deleteRev;

      // Persist to server backend database & broadcast
      try {
        const serverRes = await callServerApi('/delete-evaluations', 'POST', { period });
        if (serverRes && serverRes.success && serverRes.db) {
          applyServerDb(serverRes.db);
        }
      } catch (srvErr) {
        console.warn('Server delete evaluations error:', srvErr);
      }

      // Sync deletion to Firebase Firestore without rewriting full ticket_chunks
      if (firestoreQuotaExceededGlobal) {
        toDelete.forEach((ev) => recordLocalEvalDelete(ev.id));
        await callServerApi('/merge-local', 'POST', {
          deletedEvaluationIds: toDelete.map((ev) => ev.id),
        });
      } else {
        try {
          const deleteIdsArr = toDelete.map((ev) => toSafeDocId(ev.id));
          for (let i = 0; i < deleteIdsArr.length; i += 300) {
            if (firestoreQuotaExceededGlobal) break;
            const chunk = deleteIdsArr.slice(i, i + 300);
            const delBatch = writeBatch(db);
            chunk.forEach((docId) => delBatch.delete(doc(db, 'evaluations', docId)));
            await runFirestoreWriteWithTimeout(delBatch.commit(), 8000);
          }
          if (firestoreQuotaExceededGlobal) {
            toDelete.forEach((ev) => recordLocalEvalDelete(ev.id));
          } else {
            await safeSetDoc(doc(db, 'config', 'sheetConfig'), updatedCfg);
          }
        } catch (fsErr: any) {
          if (isQuotaError(fsErr)) {
            notifyQuotaExceeded(true);
            toDelete.forEach((ev) => recordLocalEvalDelete(ev.id));
          }
          console.warn('Firestore delete evaluations error:', fsErr);
        }
      }

      return {
        success: true,
        message: `Berhasil menghapus ${toDelete.length} data evaluasi/sampling untuk periode ${period === 'all' ? 'Semua Periode' : period}.`,
        count: toDelete.length,
      };
    } catch (e: any) {
      return { success: false, message: e?.message || 'Gagal menghapus data evaluasi.', count: 0 };
    }
  };

  const resetSamplingEvaluation = async (
    evaluationId: string
  ): Promise<{ success: boolean; message: string }> => {
    try {
      const currentEvals =
        latestEvaluationsRef.current.length > 0 ? latestEvaluationsRef.current : evaluations;
      const currentTickets =
        latestTicketsRef.current.length > 0 ? latestTicketsRef.current : tickets;
      const currentCals =
        latestCalibrationsRef.current.length > 0 ? latestCalibrationsRef.current : calibrations;

      const target = currentEvals.find((e) => e.id === evaluationId);
      if (!target) {
        return { success: false, message: 'Data hasil sampling tidak ditemukan atau sudah direset.' };
      }

      const normalizedTicketNo = String(target.nomorTiket || target.ticket?.nomorTiket || '')
        .trim()
        .toLowerCase();

      // Rule 1: Calibrated tickets cannot be reset
      const isCalibrated =
        Boolean(target.isCalibrated) ||
        Boolean(target.calibrationId) ||
        Boolean(target.calibratedBy) ||
        currentCals.some(
          (c) =>
            c.samplingEvaluationId === target.id ||
            (normalizedTicketNo !== '' &&
              String(c.nomorTiket || '').trim().toLowerCase() === normalizedTicketNo)
        );
      if (isCalibrated) {
        return {
          success: false,
          message: `Tiket ${target.nomorTiket} sudah dikalibrasi sehingga tidak dapat direset.`,
        };
      }

      // Rule 2: Tickets past rebuttal period or with final rebuttal decision cannot be reset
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
          message: `Tiket ${target.nomorTiket} sudah selesai masa sanggah atau sudah memiliki nilai akhir sehingga tidak dapat direset.`,
        };
      }

      // Rule 3: Remove evaluation & revert matching ticket(s) back to unsampled
      const remainingEvaluations = currentEvals.filter((e) => e.id !== target.id);
      let matchedTicket = false;
      const updatedTickets = currentTickets.map((t) => {
        const tNo = String(t.nomorTiket || '').trim().toLowerCase();
        if (t.samplingId === target.id || (normalizedTicketNo !== '' && tNo === normalizedTicketNo)) {
          matchedTicket = true;
          const { samplingId: _removed, ...rest } = t;
          return { ...rest, sampled: false };
        }
        return t;
      });

      const remainingTickets =
        !matchedTicket && target.ticket
          ? (() => {
              const { samplingId: _removed, ...restTicket } = target.ticket;
              return [{ ...restTicket, sampled: false }, ...updatedTickets];
            })()
          : updatedTickets;

      latestEvaluationsRef.current = remainingEvaluations;
      latestTicketsRef.current = remainingTickets;
      setEvaluations(remainingEvaluations);
      setTickets(remainingTickets);
      safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(remainingEvaluations));
      safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(remainingTickets));

      const resetRev = Date.now();
      const updatedCfg: GoogleSheetConfig = {
        ...latestSheetConfigRef.current,
        totalSyncedRows: remainingTickets.length,
        totalEvaluations: remainingEvaluations.length,
        totalCalibrations: currentCals.length,
        syncRevision: resetRev,
      };
      latestSheetConfigRef.current = updatedCfg;
      setSheetConfig(updatedCfg);
      safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(updatedCfg));
      lastFirebaseRevisionRef.current = resetRev;

      // Rule 4: Persist & broadcast across all users (Server DB + SSE + Firebase Firestore)
      if (firestoreQuotaExceededGlobal) {
        recordLocalEvalDelete(target.id);
      }

      try {
        await callServerApi('/reset-evaluation', 'POST', { evaluationId: target.id });
      } catch (srvErr) {
        console.warn('Server reset evaluation error:', srvErr);
      }

      try {
        const delRes = await safeDeleteDoc(doc(db, 'evaluations', toSafeDocId(target.id)), `evaluations/${target.id}`);
        if (delRes.quotaExceeded || firestoreQuotaExceededGlobal) {
          recordLocalEvalDelete(target.id);
          await callServerApi('/merge-local', 'POST', { deletedEvaluationIds: [target.id] });
        } else {
          await safeSetDoc(doc(db, 'config', 'sheetConfig'), updatedCfg);
        }
      } catch (fsErr) {
        console.warn('Firestore reset evaluation error:', fsErr);
      }

      return {
        success: true,
        message: `Hasil sampling tiket ${target.nomorTiket} berhasil direset. Tiket kini berstatus belum sampling untuk semua user.`,
      };
    } catch (e: any) {
      return { success: false, message: e?.message || 'Gagal mereset hasil sampling tiket.' };
    }
  };

  const deduplicateExistingTickets = async (): Promise<{
    success: boolean;
    removedCount: number;
    keptSampledCount: number;
    totalCount: number;
    message: string;
  }> => {
    try {
      const localDeletes = new Set(readLocalJson<string[]>(LOCAL_EVAL_DELETES_KEY, []));
      const evalRes = deduplicateEvaluationsByTicketNumber(latestEvaluationsRef.current, localDeletes);
      const ticketRes = deduplicateTicketsPrioritizingSampled(
        latestTicketsRef.current,
        evalRes.evaluations,
        localDeletes
      );

      if (evalRes.removedCount > 0) {
        const sortedEvals = sortEvaluationsBySamplingDateDesc(evalRes.evaluations);
        latestEvaluationsRef.current = sortedEvals;
        setEvaluations(sortedEvals);
        safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(sortedEvals));
      }

      if (ticketRes.changed || ticketRes.removedCount > 0) {
        const now = formatJakartaTime(new Date());
        const dedupeRev = Date.now();
        safeStorage.setItem(STORAGE_KEYS.SYNC_REV, String(dedupeRev));
        lastFirebaseRevisionRef.current = dedupeRev;

        const updatedCfg: GoogleSheetConfig = {
          ...latestSheetConfigRef.current,
          totalSyncedRows: ticketRes.tickets.length,
          totalEvaluations: latestEvaluationsRef.current.length,
          totalCalibrations: latestCalibrationsRef.current.length,
          syncRevision: dedupeRev,
        };

        latestTicketsRef.current = ticketRes.tickets;
        setTickets(ticketRes.tickets);
        safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(ticketRes.tickets));
        latestSheetConfigRef.current = updatedCfg;
        setSheetConfig(updatedCfg);
        safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(updatedCfg));

        try {
          await callServerApi('/deduplicate-tickets', 'POST', {});
          await callServerApi('/sync-state', 'POST', {
            state: {
              tickets: ticketRes.tickets,
              evaluations: latestEvaluationsRef.current,
              sheetConfig: updatedCfg,
            },
          });
        } catch (srvErr) {
          console.warn('Server deduplicate tickets sync warning:', srvErr);
        }

        if (!firestoreQuotaExceededGlobal) {
          try {
            await saveTicketsToFirestore(ticketRes.tickets, now, dedupeRev);
            await safeSetDoc(doc(db, 'config', 'sheetConfig'), updatedCfg);
          } catch (fsErr) {
            console.warn('Firestore deduplicate tickets deferred:', fsErr);
          }
        }
      } else {
        try {
          await callServerApi('/deduplicate-tickets', 'POST', {});
        } catch {
          // ignore
        }
      }

      const message =
        ticketRes.removedCount > 0
          ? ticketRes.keptSampledCount > 0
            ? `Berhasil menghapus ${ticketRes.removedCount} data duplikat (${ticketRes.duplicateGroupsCount} nomor tiket ganda). Data yang sudah disampling (${ticketRes.keptSampledCount} tiket) diprioritaskan tetap dipertahankan. Total unik: ${ticketRes.tickets.length} tiket.`
            : `Berhasil menghapus ${ticketRes.removedCount} data duplikat (${ticketRes.duplicateGroupsCount} nomor tiket ganda). Total unik saat ini: ${ticketRes.tickets.length} tiket.`
          : `Pengecekan selesai: seluruh ${ticketRes.tickets.length} tiket sudah memiliki nomor tiket unik (tidak ditemukan duplikat).`;

      return {
        success: true,
        removedCount: ticketRes.removedCount,
        keptSampledCount: ticketRes.keptSampledCount,
        totalCount: ticketRes.tickets.length,
        message,
      };
    } catch (e: any) {
      return {
        success: false,
        removedCount: 0,
        keptSampledCount: 0,
        totalCount: latestTicketsRef.current.length,
        message: e?.message || 'Gagal memeriksa data duplikat.',
      };
    }
  };

  const importEvaluationsFromExcel = async (
    file: File,
    onProgress?: (percent: number, stepText: string) => void
  ): Promise<{ success: boolean; message: string; count?: number; error?: string }> => {
    const yieldFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    try {
      onProgress?.(5, 'Membaca berkas Excel dari perangkat...');
      await yieldFrame();
      const arrayBuffer = await file.arrayBuffer();
      onProgress?.(12, 'Mengekstrak lembar kerja Excel...');
      await yieldFrame();

      const parseDelimitedText = (rawText: string): any[][] => {
        const text = rawText.replace(/^\uFEFF/, '').trim();
        if (!text) return [];
        const delimiter = detectDelimiter(text);
        const parsedRows: string[][] = [];
        let currentRow: string[] = [];
        let currentCell = '';
        let insideQuotes = false;

        for (let i = 0; i < text.length; i++) {
          const char = text[i];
          const nextChar = text[i + 1];
          if (char === '"') {
            if (insideQuotes && nextChar === '"') {
              currentCell += '"';
              i++;
            } else {
              insideQuotes = !insideQuotes;
            }
          } else if (char === delimiter && !insideQuotes) {
            currentRow.push(currentCell.trim());
            currentCell = '';
          } else if ((char === '\r' || char === '\n') && !insideQuotes) {
            if (char === '\r' && nextChar === '\n') i++;
            currentRow.push(currentCell.trim());
            currentCell = '';
            if (currentRow.some((c) => c !== '')) {
              parsedRows.push(currentRow);
            }
            currentRow = [];
          } else {
            currentCell += char;
          }
        }
        if (currentCell !== '' || currentRow.length > 0) {
          currentRow.push(currentCell.trim());
          if (currentRow.some((c) => c !== '')) {
            parsedRows.push(currentRow);
          }
        }
        return parsedRows;
      };

      const activeIndicators = indicators.length > 0 ? indicators : INITIAL_INDICATORS;

      const normalizeHeaderClean = (val: any): string =>
        String(val || '')
          .trim()
          .toLowerCase()
          .replace(/&/g, 'dan')
          .replace(/anaisis|analisa/g, 'analisis')
          .replace(/aasurance/g, 'assurance')
          .replace(/[^a-z0-9]/g, '');

      const normalizeIndicatorHeaderClean = (val: any): string => {
        const stripped = String(val || '')
          .trim()
          .toLowerCase()
          .replace(/^indikator\s*(?:#?\s*\d+)?\s*[-:.]?\s*/i, '')
          .replace(/^\d+\s*[-.):]\s*/i, '')
          .replace(/\(\s*\d+(?:[.,]\d+)?\s*%\s*\)/g, '')
          .replace(/\[\s*\d+\s*\]$/g, '')
          .replace(/&/g, 'dan')
          .replace(/anaisis|analisa/g, 'analisis');
        return stripped.replace(/[^a-z0-9]/g, '');
      };

      const indicatorNormList = activeIndicators.map((ind) => ({
        ind,
        normName: normalizeIndicatorHeaderClean(ind.nama),
        fullNorm: normalizeHeaderClean(ind.nama),
      }));

      type HeaderFieldKey =
        | 'nomorTiket'
        | 'tanggalTiket'
        | 'tanggalSampling'
        | 'kategori'
        | 'pokokMasalah'
        | 'topikMasalah'
        | 'isiKeluhan'
        | 'isiJawaban'
        | 'rating'
        | 'namaPetugas'
        | 'interaksi'
        | 'petugasTeam'
        | 'qaName'
        | 'nilaiAwal'
        | 'nilaiFinal'
        | 'catatan'
        | 'catatanPutusan'
        | 'statusPutusan'
        | 'adaSanggahan'
        | 'alasanSanggahan'
        | 'argumenPetugas'
        | 'status';

      const classifyMetadataHeader = (rawHeader: any): HeaderFieldKey | null => {
        const clean = normalizeHeaderClean(rawHeader);
        if (!clean) return null;

        if (
          clean === 'nomortiket' ||
          clean === 'notiket' ||
          clean === 'ticketid' ||
          clean === 'noticket' ||
          clean === 'kodetiket' ||
          clean === 'idtiket' ||
          (clean.includes('nomor') && clean.includes('tiket'))
        ) {
          return 'nomorTiket';
        }
        if (clean.includes('tanggalsampling') || clean.includes('tglsampling') || clean === 'samplingdate') {
          return 'tanggalSampling';
        }
        if (
          clean.includes('tanggaltiket') ||
          clean.includes('tgltiket') ||
          clean.includes('tanggalkeluhan') ||
          clean.includes('tglkeluhan') ||
          clean.includes('tanggallapor') ||
          clean.includes('tgllapor') ||
          clean.includes('tanggalmasuk') ||
          clean === 'tanggal' ||
          clean === 'tgl' ||
          clean === 'date'
        ) {
          return 'tanggalTiket';
        }
        if (
          clean === 'kategori' ||
          clean === 'category' ||
          clean === 'kategoritiket' ||
          clean === 'kategorilayanan' ||
          clean === 'jenistiket'
        ) {
          return 'kategori';
        }
        if (clean.includes('pokokmasalah') || clean === 'pokok' || clean === 'pokokpermasalahan') {
          return 'pokokMasalah';
        }
        if (clean.includes('topikmasalah') || clean === 'topik' || clean === 'subtopik') {
          return 'topikMasalah';
        }
        if (
          clean.includes('isikeluhan') ||
          clean === 'keluhan' ||
          clean === 'keluhanpeserta' ||
          clean === 'pertanyaan' ||
          clean === 'uraiankeluhan'
        ) {
          return 'isiKeluhan';
        }
        if (
          clean.includes('isijawaban') ||
          clean === 'jawaban' ||
          clean === 'jawabanpetugas' ||
          clean === 'respons' ||
          clean === 'responpetugas'
        ) {
          return 'isiJawaban';
        }
        if (clean === 'rating' || clean === 'ratingpeserta' || clean.includes('bintang')) {
          return 'rating';
        }
        if (
          clean === 'interaksi' ||
          clean === 'interkasi' ||
          ((clean.includes('interaksi') || clean.includes('interkasi')) &&
            !clean.includes('tanggal') &&
            !clean.includes('tgl')) ||
          clean === 'kanal' ||
          clean === 'channel'
        ) {
          return 'interaksi';
        }
        if (clean === 'timpetugas' || clean === 'tim' || clean === 'team' || clean === 'kelompoktim') {
          return 'petugasTeam';
        }
        if (
          clean === 'namapetugas' ||
          clean === 'petugas' ||
          clean === 'petugaslayanan' ||
          clean === 'agent' ||
          clean === 'namaagent' ||
          clean === 'namacs' ||
          clean === 'namaoperator'
        ) {
          return 'namaPetugas';
        }
        if (
          clean.includes('qualityassurance') ||
          clean.includes('asesorqa') ||
          clean === 'qa' ||
          clean === 'namaqa' ||
          clean === 'petugasqa' ||
          clean === 'qapenilai' ||
          clean === 'evaluator' ||
          clean === 'asesor' ||
          clean === 'penilai'
        ) {
          return 'qaName';
        }
        if (clean === 'nilaiawalqa' || clean === 'nilaiawal') {
          return 'nilaiAwal';
        }
        if (clean === 'nilaiakhirfinal' || clean === 'nilaifinal' || clean === 'nilaiakhir') {
          return 'nilaiFinal';
        }
        if (clean.includes('catatanputusan')) {
          return 'catatanPutusan';
        }
        if (clean.includes('statusputusan')) {
          return 'statusPutusan';
        }
        if (clean === 'adasanggahan') {
          return 'adaSanggahan';
        }
        if (clean === 'alasansanggahan') {
          return 'alasanSanggahan';
        }
        if (clean === 'argumenpetugas') {
          return 'argumenPetugas';
        }
        if (clean === 'status' || clean === 'statusevaluasi') {
          return 'status';
        }
        if (
          clean === 'catatan' ||
          clean === 'catatanawalqa' ||
          clean === 'catatanqa' ||
          clean === 'catatanevaluasi' ||
          clean === 'notes' ||
          clean === 'komentar'
        ) {
          return 'catatan';
        }
        return null;
      };

      const findMatchingIndicatorId = (rawHeader: any, assignedIds: Set<string>): string | null => {
        const cleanFull = normalizeHeaderClean(rawHeader);
        const cleanInd = normalizeIndicatorHeaderClean(rawHeader);
        if (!cleanFull && !cleanInd) return null;

        const exact = indicatorNormList.find(
          (item) =>
            !assignedIds.has(item.ind.id) &&
            ((cleanInd && item.normName === cleanInd) || item.fullNorm === cleanFull)
        );
        if (exact) return exact.ind.id;

        const sopMatch = String(rawHeader || '').match(/indikator\s*#?\s*(\d+)/i);
        if (sopMatch) {
          const sopNum = Number(sopMatch[1]);
          const bySop = indicatorNormList.find(
            (item) => !assignedIds.has(item.ind.id) && item.ind.nomorSOP === sopNum
          );
          if (bySop) return bySop.ind.id;
        }

        if (cleanInd.length >= 5) {
          const partial = indicatorNormList.find(
            (item) =>
              !assignedIds.has(item.ind.id) &&
              item.normName.length >= 5 &&
              (item.normName.includes(cleanInd) || cleanInd.includes(item.normName))
          );
          if (partial) return partial.ind.id;
        }
        return null;
      };

      const isCsvFile = file.name.toLowerCase().endsWith('.csv');
      let rows: any[][] = [];

      if (isCsvFile) {
        const decodedText = new TextDecoder('utf-8').decode(arrayBuffer);
        rows = parseDelimitedText(decodedText);
      } else {
        const workbook = XLSX.read(arrayBuffer, { type: 'array', cellDates: false, cellNF: true, cellText: true });
        if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
          return { success: false, message: 'File Excel tidak memiliki lembar kerja (sheet).' };
        }

        let bestSheetRows: any[][] = [];
        let bestSheetRank = -1;

        for (const sName of workbook.SheetNames) {
          const sObj = workbook.Sheets[sName];
          const sRows: any[][] = sheetToRowsPreservingText(sObj);
          if (!sRows || sRows.length < 2) continue;
          let sheetBestHeaderScore = 0;
          for (let r = 0; r < Math.min(10, sRows.length); r++) {
            const candidate = sRows[r];
            if (!Array.isArray(candidate)) continue;
            let rowScore = 0;
            const tmpAssigned = new Set<string>();
            candidate.forEach((cell) => {
              if (classifyMetadataHeader(cell)) rowScore += 2;
              else {
                const matchedInd = findMatchingIndicatorId(cell, tmpAssigned);
                if (matchedInd) {
                  tmpAssigned.add(matchedInd);
                  rowScore += 2;
                }
              }
            });
            if (rowScore > sheetBestHeaderScore) sheetBestHeaderScore = rowScore;
          }
          const rank = sheetBestHeaderScore * 1000 + sRows.length;
          if (rank > bestSheetRank) {
            bestSheetRank = rank;
            bestSheetRows = sRows;
          }
        }

        rows =
          bestSheetRows.length >= 2
            ? bestSheetRows
            : sheetToRowsPreservingText(workbook.Sheets[workbook.SheetNames[0]]);

        if (
          rows.length >= 2 &&
          rows.every((r) => Array.isArray(r) && r.length <= 1) &&
          rows.slice(0, 3).some((r) => /[;\t]/.test(String(r?.[0] || '')))
        ) {
          const decodedText = new TextDecoder('utf-8').decode(arrayBuffer);
          const delimitedRows = parseDelimitedText(decodedText);
          if (delimitedRows.length >= 2) {
            rows = delimitedRows;
          }
        }
      }

      if (!rows || rows.length < 2) {
        return { success: false, message: 'File Excel kosong atau tidak memiliki baris data.' };
      }

      let headerRowIndex = 0;
      let bestHeaderScore = -1;
      for (let r = 0; r < Math.min(10, rows.length); r++) {
        const candidate = rows[r];
        if (!Array.isArray(candidate) || candidate.every((c) => c === '' || c === null || c === undefined)) {
          continue;
        }
        let score = 0;
        const tempAssigned = new Set<string>();
        candidate.forEach((cell) => {
          if (classifyMetadataHeader(cell)) score += 2;
          else {
            const matchedInd = findMatchingIndicatorId(cell, tempAssigned);
            if (matchedInd) {
              tempAssigned.add(matchedInd);
              score += 2;
            }
          }
        });
        if (score > bestHeaderScore) {
          bestHeaderScore = score;
          headerRowIndex = r;
        }
      }

      const headerRow = Array.isArray(rows[headerRowIndex]) ? rows[headerRowIndex] : [];
      const colMap: Partial<Record<HeaderFieldKey, number>> = {};
      const indicatorColMap = new Map<string, number>();
      const assignedIndicatorIds = new Set<string>();

      headerRow.forEach((rawCell, colIdx) => {
        const metaKey = classifyMetadataHeader(rawCell);
        if (metaKey) {
          if (colMap[metaKey] === undefined) {
            colMap[metaKey] = colIdx;
          }
          return;
        }
        const matchedIndId = findMatchingIndicatorId(rawCell, assignedIndicatorIds);
        if (matchedIndId) {
          assignedIndicatorIds.add(matchedIndId);
          indicatorColMap.set(matchedIndId, colIdx);
        }
      });

      const hasRecognizedMetadata =
        colMap.nomorTiket !== undefined ||
        colMap.namaPetugas !== undefined ||
        colMap.tanggalSampling !== undefined ||
        colMap.kategori !== undefined;

      if (!hasRecognizedMetadata && indicatorColMap.size === 0 && headerRow.length >= 11) {
        colMap.nomorTiket = 0;
        colMap.tanggalTiket = 1;
        colMap.kategori = 2;
        colMap.pokokMasalah = 3;
        colMap.topikMasalah = 4;
        colMap.isiKeluhan = 5;
        colMap.isiJawaban = 6;
        colMap.rating = 7;
        colMap.namaPetugas = 8;
        colMap.tanggalSampling = 9;
        colMap.qaName = 10;
        activeIndicators.forEach((ind, idx) => {
          if (11 + idx < headerRow.length) {
            indicatorColMap.set(ind.id, 11 + idx);
          }
        });
        if (11 + activeIndicators.length < headerRow.length) {
          colMap.catatan = 11 + activeIndicators.length;
        }
      } else if (
        hasRecognizedMetadata &&
        indicatorColMap.size === 0 &&
        headerRow.length >= 11 + activeIndicators.length
      ) {
        const usedCols = new Set(Object.values(colMap).filter((v): v is number => v !== undefined));
        activeIndicators.forEach((ind, idx) => {
          const candidateIdx = 11 + idx;
          if (candidateIdx < headerRow.length && !usedCols.has(candidateIdx)) {
            indicatorColMap.set(ind.id, candidateIdx);
          }
        });
      }

      if (!hasRecognizedMetadata && indicatorColMap.size === 0 && headerRow.length < 4) {
        return {
          success: false,
          message:
            'Kolom header file Excel tidak terbaca. Pastikan file menggunakan template resmi atau format CSV/XLSX dengan kolom standar.',
        };
      }

      const indicatorPercentScale = new Map<string, boolean>();
      indicatorColMap.forEach((colIdx, indId) => {
        const rawHeader = String(headerRow[colIdx] || '');
        let isPercentageColumn = /\(\s*\d+(?:[.,]\d+)?\s*%\s*\)/.test(rawHeader) || /^indikator\b/i.test(rawHeader);
        if (!isPercentageColumn) {
          for (let r = headerRowIndex + 1; r < rows.length; r++) {
            const val = rows[r]?.[colIdx];
            if (val === '' || val === null || val === undefined) continue;
            const s = String(val).trim();
            if (s.endsWith('%')) {
              isPercentageColumn = true;
              break;
            }
            const n = Number(s.replace(',', '.'));
            if (!isNaN(n) && n > 3) {
              isPercentageColumn = true;
              break;
            }
          }
        }
        indicatorPercentScale.set(indId, isPercentageColumn);
      });

      const userMapByName = new Map<string, User>();
      users.forEach((u) => userMapByName.set(u.name.trim().toLowerCase(), u));
      const newUsersToSave: User[] = [];
      const updatedUsersToSave: User[] = [];
      const defaultQaUser = users.find((u) => u.role === 'qa');
      const uploadTodayStr = formatJakartaTime(new Date()).slice(0, 10);

      // Read latest authoritative evaluations & tickets so previously sampled dates are never lost
      const localDeletes = new Set(readLocalJson<string[]>(LOCAL_EVAL_DELETES_KEY, []));
      const baseEvaluations = deduplicateEvaluationsByTicketNumber(
        latestEvaluationsRef.current.length > 0 ? latestEvaluationsRef.current : evaluations,
        localDeletes
      ).evaluations;
      const baseTickets =
        latestTicketsRef.current.length > 0 ? latestTicketsRef.current : tickets;

      const existingEvalTicketSet = new Set<string>(
        baseEvaluations
          .map((e) => normalizeTicketNumberKey(e.nomorTiket || e.ticket?.nomorTiket))
          .filter(Boolean)
      );
      const seenImportedTicketSet = new Set<string>();
      let skippedExistingCount = 0;
      let skippedDuplicateInFileCount = 0;

      const totalBobot = activeIndicators.reduce((acc, i) => acc + (Number(i.bobot) || 0), 0) || 100;
      const indicatorWeightMap = new Map<string, number>(
        activeIndicators.map((i) => [i.id, Number(i.bobot) || 0])
      );

      const inferClosestNilai = (pctVal: number, options: IndicatorNilaiOption[]): IndicatorNilaiKey => {
        const numericOpts = options.filter((o) => o.nilai !== 'N/A');
        const candidates = numericOpts.length > 0 ? numericOpts : options;
        let best = candidates[0];
        let minDiff = Infinity;
        for (let k = 0; k < candidates.length; k++) {
          const opt = candidates[k];
          const diff = Math.abs(getOptionPercentage(opt) - pctVal);
          if (diff < minDiff) {
            minDiff = diff;
            best = opt;
          }
        }
        return best?.nilai || '3';
      };

      const precomputedIndicators = activeIndicators.map((ind) => {
        const options: IndicatorNilaiOption[] =
          ind.pilihanNilai && ind.pilihanNilai.length > 0 ? ind.pilihanNilai : DEFAULT_NILAI_OPTIONS;
        const optByKey = new Map<IndicatorNilaiKey, IndicatorNilaiOption>(
          options.map((o) => [o.nilai, o])
        );
        const defaultOpt = optByKey.get('3') || options[options.length - 1];
        return {
          ind,
          options,
          optByKey,
          defaultNilai: (defaultOpt?.nilai || '3') as IndicatorNilaiKey,
          defaultScore: defaultOpt ? getOptionPercentage(defaultOpt) : 100,
          colIdx: indicatorColMap.get(ind.id),
          isPercentCol: indicatorPercentScale.get(ind.id) ?? false,
        };
      });

      const parseDmyDate = (val: any): string => {
        if (!val) return new Date().toISOString().slice(0, 10);
        if (val instanceof Date && !isNaN(val.getTime())) {
          const y = val.getFullYear();
          const m = String(val.getMonth() + 1).padStart(2, '0');
          const d = String(val.getDate()).padStart(2, '0');
          return `${y}-${m}-${d}`;
        }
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
            const date = new Date(Math.round((val - 25569) * 86400 * 1000));
            if (!isNaN(date.getTime())) return date.toISOString().slice(0, 10);
          }
        }
        const str = String(val).trim();
        const matchDmy = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
        if (matchDmy) {
          let p1 = Number(matchDmy[1]);
          let p2 = Number(matchDmy[2]);
          const y = matchDmy[3];
          if (p2 > 12 && p1 <= 12) {
            const tmp = p1;
            p1 = p2;
            p2 = tmp;
          }
          const d = String(Math.min(31, Math.max(1, p1))).padStart(2, '0');
          const m = String(Math.min(12, Math.max(1, p2))).padStart(2, '0');
          return `${y}-${m}-${d}`;
        }
        if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
          return str.slice(0, 10);
        }
        const parsed = new Date(str);
        if (!isNaN(parsed.getTime())) {
          return formatJakartaTime(parsed, 'date');
        }
        return formatJakartaTime(new Date(), 'date');
      };

      const parseDmyDateTime = (val: any): { date: string; time: string } => {
        if (!val) return { date: formatJakartaTime(new Date(), 'date'), time: '' };
        if (val instanceof Date && !isNaN(val.getTime())) {
          const full = formatJakartaTime(val, 'datetime');
          return { date: full.slice(0, 10), time: full.slice(11, 19) };
        }
        if (typeof val === 'number') {
          try {
            const parsed = XLSX.SSF.parse_date_code(val);
            if (parsed) {
              const date = `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
              const hasTime = (val % 1) !== 0 || parsed.H > 0 || parsed.M > 0 || parsed.S > 0;
              const time = hasTime
                ? `${String(parsed.H || 0).padStart(2, '0')}:${String(parsed.M || 0).padStart(2, '0')}:${String(parsed.S || 0).padStart(2, '0')}`
                : '';
              return { date, time };
            }
          } catch {
            const dateObj = new Date(Math.round((val - 25569) * 86400 * 1000));
            if (!isNaN(dateObj.getTime())) {
              return { date: formatJakartaTime(dateObj, 'date'), time: '' };
            }
          }
        }
        const str = String(val).trim();
        if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(str)) {
          const parsedMs = Date.parse(str);
          if (!Number.isNaN(parsedMs)) {
            const full = formatJakartaTime(new Date(parsedMs), 'datetime');
            return { date: full.slice(0, 10), time: full.slice(11, 19) };
          }
        }
        const timeMatch = str.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
        const time = timeMatch
          ? `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}:${(timeMatch[3] || '00').padStart(2, '0')}`
          : '';
        const matchDmy = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
        if (matchDmy) {
          const d = matchDmy[1].padStart(2, '0');
          const m = matchDmy[2].padStart(2, '0');
          const y = matchDmy[3];
          return { date: `${y}-${m}-${d}`, time };
        }
        if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
          return { date: str.slice(0, 10), time };
        }
        const parsed = new Date(str);
        if (!isNaN(parsed.getTime())) {
          return { date: formatJakartaTime(parsed, 'date'), time };
        }
        return { date: formatJakartaTime(new Date(), 'date'), time: '' };
      };

      const importBatchTs = Date.now();
      const newEvaluations: SamplingEvaluation[] = [];
      const newTickets: Ticket[] = [];
      const dataStartRow = headerRowIndex + 1;
      const totalRows = Math.max(1, rows.length - dataStartRow);

      onProgress?.(22, `Memproses ${totalRows} baris data Excel...`);
      await yieldFrame();

      for (let r = dataStartRow; r < rows.length; r++) {
        const row = rows[r];
        if (!row || !Array.isArray(row) || row.every((c) => c === '' || c === undefined || c === null)) {
          continue;
        }

        const dataIndex = r - dataStartRow + 1;
        if (dataIndex % 40 === 0 || dataIndex === 1) {
          const pct = Math.min(84, 22 + Math.round((dataIndex / totalRows) * 62));
          onProgress?.(pct, `Memproses baris ${dataIndex} dari ${totalRows} (Menghitung nilai indikator)...`);
          await yieldFrame();
        }

        const getCell = (colIdx: number | undefined): any =>
          colIdx !== undefined && colIdx >= 0 && colIdx < row.length ? row[colIdx] : undefined;

        const readStr = (colIdx: number | undefined, fallback = ''): string => {
          const val = getCell(colIdx);
          if (val === undefined || val === null) return fallback;
          const s = String(val).trim();
          return s === '' ? fallback : s;
        };

        const rawNomorTiket = cleanTicketNumberText(getCell(colMap.nomorTiket));
        const nomorTiket =
          rawNomorTiket || `TKT-${new Date().getFullYear()}-${String(dataIndex).padStart(4, '0')}`;
        const normTicketKey = normalizeTicketNumberKey(nomorTiket);

        if (normTicketKey && existingEvalTicketSet.has(normTicketKey)) {
          skippedExistingCount++;
          continue;
        }
        if (normTicketKey && seenImportedTicketSet.has(normTicketKey)) {
          skippedDuplicateInFileCount++;
          continue;
        }
        if (normTicketKey) {
          seenImportedTicketSet.add(normTicketKey);
        }

        const rawTanggalTiket = getCell(colMap.tanggalTiket);
        const rawTanggalSampling = getCell(colMap.tanggalSampling);
        const tanggalTiket = parseDmyDate(rawTanggalTiket || rawTanggalSampling);
        const samplingDt = parseDmyDateTime(rawTanggalSampling || rawTanggalTiket);
        const tanggalSampling = samplingDt.date;
        const sampledTime = samplingDt.time || '09:00:00';
        const sampledAt = `${tanggalSampling} ${sampledTime}`;
        const sampledAtMs = parseSamplingDateTimeToMs(sampledAt);
        const kategori = cleanCategory(readStr(colMap.kategori, 'Informasi'));
        const pokokMasalah = readStr(colMap.pokokMasalah, 'Pelayanan Faskes');
        const topikMasalah = readStr(colMap.topikMasalah, 'Layanan Umum');
        const isiKeluhan = readStr(colMap.isiKeluhan, 'Keluhan peserta dari upload history.');
        const isiJawaban = readStr(colMap.isiJawaban, 'Jawaban petugas dari upload history.');
        const rating = normalizeRating(getCell(colMap.rating));
        const namaPetugas = readStr(colMap.namaPetugas, 'Petugas Layanan');
        const interaksi = readStr(colMap.interaksi, '');
        const fallbackQaName =
          currentUser?.role === 'qa' && currentUser?.name
            ? currentUser.name
            : defaultQaUser?.name || currentUser?.name || 'Quality Assurance';
        const qaName = readStr(colMap.qaName, fallbackQaName);

        const scores: IndicatorScore[] = precomputedIndicators.map((meta) => {
          const { ind, options, optByKey, defaultNilai, defaultScore, colIdx, isPercentCol } = meta;
          let selectedNilai: IndicatorNilaiKey = defaultNilai;
          let scoreNum = defaultScore;

          const cellVal = getCell(colIdx);

          if (cellVal !== undefined && cellVal !== '' && cellVal !== null) {
            const rawStr = String(cellVal).trim();
            const upperStr = rawStr.toUpperCase();

            if (upperStr === 'N/A' || upperStr === 'NA' || upperStr === '-' || upperStr === 'TIDAK RELEVAN') {
              const naOpt = optByKey.get('N/A');
              selectedNilai = 'N/A';
              scoreNum = naOpt ? getOptionPercentage(naOpt) : 100;
            } else {
              const nilaiLabelMatch = upperStr.match(/^NILAI\s*(N\/A|0|1|2|3)\b/);
              if (nilaiLabelMatch) {
                const matchedKey = nilaiLabelMatch[1] as IndicatorNilaiKey;
                const matchedOpt = optByKey.get(matchedKey);
                selectedNilai = matchedKey;
                scoreNum = matchedOpt ? getOptionPercentage(matchedOpt) : 100;
              } else if (rawStr.endsWith('%')) {
                const pctParsed = parseFloat(rawStr.slice(0, -1).replace(',', '.'));
                if (!isNaN(pctParsed)) {
                  scoreNum = Math.min(100, Math.max(0, Math.round(pctParsed)));
                  selectedNilai = inferClosestNilai(scoreNum, options);
                }
              } else {
                const num = Number(rawStr.replace(',', '.'));
                if (!isNaN(num)) {
                  if (!isPercentCol && (num === 0 || num === 1 || num === 2 || num === 3)) {
                    const key = String(num) as IndicatorNilaiKey;
                    const opt = optByKey.get(key);
                    selectedNilai = key;
                    scoreNum = opt ? getOptionPercentage(opt) : num === 0 ? 0 : num === 1 ? 50 : num === 2 ? 75 : 100;
                  } else if (num >= 0 && num <= 3 && !isPercentCol) {
                    const roundedKey = String(Math.round(num)) as IndicatorNilaiKey;
                    const opt = optByKey.get(roundedKey);
                    selectedNilai = roundedKey;
                    scoreNum = opt ? getOptionPercentage(opt) : Math.round((num / 3) * 100);
                  } else {
                    scoreNum = Math.min(100, Math.max(0, Math.round(num)));
                    selectedNilai = inferClosestNilai(scoreNum, options);
                  }
                }
              }
            }
          }

          return {
            indicatorId: ind.id,
            score: scoreNum,
            selectedNilai,
            notes: `Nilai dari upload Excel: ${cellVal ?? selectedNilai} (${scoreNum}%)`,
          };
        });

        const rawCatatan = readStr(colMap.catatan);
        const catatan =
          rawCatatan && rawCatatan !== '-' ? rawCatatan : 'Diimpor dari Excel History & Nilai Akhir.';

        const weightedSum = scores.reduce(
          (acc, s) => acc + s.score * (indicatorWeightMap.get(s.indicatorId) || 0),
          0
        );
        const computedScore = Math.round((weightedSum / totalBobot) * 10) / 10;

        const rawNilaiAwal = getCell(colMap.nilaiAwal);
        const hasExplicitNilaiAwal =
          rawNilaiAwal !== undefined && rawNilaiAwal !== '' && !isNaN(Number(rawNilaiAwal));
        const rawNilaiFinal = getCell(colMap.nilaiFinal);
        const hasExplicitNilaiFinal =
          rawNilaiFinal !== undefined && rawNilaiFinal !== '' && !isNaN(Number(rawNilaiFinal));

        const parsedNilaiFinal = hasExplicitNilaiFinal
          ? Number(rawNilaiFinal)
          : hasExplicitNilaiAwal
            ? Number(rawNilaiAwal)
            : computedScore;
        const parsedNilaiAwal = hasExplicitNilaiAwal
          ? Number(rawNilaiAwal)
          : indicatorColMap.size > 0
            ? computedScore
            : parsedNilaiFinal;

        const nilaiAwal = parsedNilaiAwal;
        const nilaiFinal = parsedNilaiFinal;

        const rawTimPetugas = readStr(colMap.petugasTeam);
        const normalizedNamaPetugasKey = namaPetugas.trim().toLowerCase();
        const normalizedQaKey = qaName.trim().toLowerCase();

        let petugasObj = userMapByName.get(normalizedNamaPetugasKey);
        if (!petugasObj && namaPetugas.trim() !== '') {
          const generatedId = `USR-P-${String(importBatchTs).slice(-4)}-${r}`;
          const cleanUser = namaPetugas.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 15) || `petugas${r}`;
          petugasObj = {
            id: generatedId,
            name: namaPetugas.trim(),
            username: cleanUser,
            role: 'petugas',
            email: `${cleanUser}@bpjskesehatan.go.id`,
            team: rawTimPetugas && rawTimPetugas !== '-' ? formatTeamLabel(rawTimPetugas) : 'TIM 1',
            nip: `260${String(dataIndex).padStart(3, '0')}`,
            password: 'kualitas99',
            division: 'Unit Layanan Informasi',
          };
          userMapByName.set(normalizedNamaPetugasKey, petugasObj);
          newUsersToSave.push(petugasObj);
        } else if (
          petugasObj &&
          !formatTeamLabel(petugasObj.team) &&
          rawTimPetugas &&
          rawTimPetugas !== '-'
        ) {
          const resolvedTeam = formatTeamLabel(rawTimPetugas);
          if (resolvedTeam) {
            petugasObj = { ...petugasObj, team: resolvedTeam };
            userMapByName.set(normalizedNamaPetugasKey, petugasObj);
            updatedUsersToSave.push(petugasObj);
          }
        }

        let qaObj = userMapByName.get(normalizedQaKey);
        if (!qaObj && qaName.trim() !== '') {
          const generatedQaId = `USR-QA-${String(importBatchTs).slice(-4)}-${r}`;
          const cleanQa = qaName.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 15) || `qa${r}`;
          qaObj = {
            id: generatedQaId,
            name: qaName.trim(),
            username: cleanQa,
            role: 'qa',
            email: `${cleanQa}@bpjskesehatan.go.id`,
            team: '',
            nip: `198${String(dataIndex).padStart(4, '0')}`,
            password: 'kualitas99',
            division: 'Unit Penjaminan Mutu Layanan',
          };
          userMapByName.set(normalizedQaKey, qaObj);
          newUsersToSave.push(qaObj);
        }

        const petugasTeam =
          (rawTimPetugas && rawTimPetugas !== '-' ? formatTeamLabel(rawTimPetugas) : '') ||
          formatTeamLabel(petugasObj?.team) ||
          'TIM 1';
        const samplingId = `SMP-IMP-${importBatchTs}-${r}`;

        const ticket: Ticket = {
          nomorTiket,
          tanggalTiket,
          kategori,
          pokokMasalah,
          topikMasalah,
          isiKeluhan,
          isiJawaban,
          rating,
          namaPetugas: petugasObj?.name || namaPetugas,
          interaksi,
          sampled: true,
          samplingId,
        };

        const rawAdaSanggahan = readStr(colMap.adaSanggahan).toLowerCase();
        const rawAlasanSanggahan = readStr(colMap.alasanSanggahan);
        const rawArgumenPetugas = readStr(colMap.argumenPetugas);
        const rawStatusPutusan = readStr(colMap.statusPutusan).toUpperCase();
        const rawCatatanPutusan = readStr(colMap.catatanPutusan);
        const rawStatus = readStr(colMap.status).toUpperCase();

        const hasRebuttal =
          rawAdaSanggahan === 'ya' ||
          (rawAlasanSanggahan !== '' && rawAlasanSanggahan !== '-') ||
          (rawArgumenPetugas !== '' && rawArgumenPetugas !== '-');

        const sanggahanData: SanggahanData | undefined = hasRebuttal
          ? {
              tanggalSanggah: tanggalSampling,
              alasanSanggahan:
                rawAlasanSanggahan && rawAlasanSanggahan !== '-' ? rawAlasanSanggahan : 'Sanggahan nilai QA',
              argumenPetugas:
                rawArgumenPetugas && rawArgumenPetugas !== '-' ? rawArgumenPetugas : '-',
              petugasName: petugasObj?.name || namaPetugas,
            }
          : undefined;

        const validPutusan =
          rawStatusPutusan === 'DITERIMA_PENUH' ||
          rawStatusPutusan === 'DITERIMA_SEBAGIAN' ||
          rawStatusPutusan === 'DITOLAK'
            ? rawStatusPutusan
            : null;

        const keputusanAkhirData: KeputusanAkhirData | undefined = validPutusan
          ? {
              tanggalKeputusan: tanggalSampling,
              qaName: qaObj?.name || qaName,
              statusPutusan: validPutusan,
              nilaiAkhir: nilaiFinal,
              finalScores: scores,
              catatanPutusanQA:
                rawCatatanPutusan && rawCatatanPutusan !== '-' ? rawCatatanPutusan : catatan,
            }
          : undefined;

        const resolvedStatus: SamplingEvaluation['status'] =
          rawStatus === 'KEPUTUSAN_AKHIR' ||
          rawStatus === 'PROSES_SANGGAHAN' ||
          rawStatus === 'MENUNGGU_REVIEW_PETUGAS' ||
          rawStatus === 'SELESAI_DITERIMA'
            ? rawStatus
            : keputusanAkhirData
              ? 'KEPUTUSAN_AKHIR'
              : sanggahanData
                ? 'PROSES_SANGGAHAN'
                : 'MENUNGGU_REVIEW_PETUGAS';

        const petugasDisplayName = petugasObj?.name || namaPetugas;
        const qaDisplayName = qaObj?.name || qaName;

        const historyLogs: AuditLog[] = [
          {
            timestamp: sampledAt,
            actor: qaDisplayName,
            role: 'Quality Assurance',
            action:
              resolvedStatus === 'MENUNGGU_REVIEW_PETUGAS'
                ? 'Import data history & nilai via Excel (Dibuka untuk Sanggahan)'
                : 'Import data history dan nilai akhir via Excel',
            note:
              resolvedStatus === 'MENUNGGU_REVIEW_PETUGAS'
                ? `Catatan QA (${qaDisplayName}): ${catatan}. Nilai Awal: ${nilaiAwal}. Diteruskan ke akun Petugas (${petugasDisplayName}) untuk sanggahan dan terpantau pada akun Team Leader (${petugasTeam}).`
                : `Catatan QA (${qaDisplayName}): ${catatan}. Nilai Final: ${nilaiFinal}. Tercatat resmi pada akun Petugas (${petugasDisplayName}) dan Team Leader (${petugasTeam}).`,
          },
        ];

        if (sanggahanData) {
          historyLogs.push({
            timestamp: `${tanggalSampling} 09:30:00`,
            actor: petugasDisplayName,
            role: 'Petugas',
            action: 'Mengajukan sanggahan penilaian mutu',
            note: `Alasan: "${sanggahanData.alasanSanggahan}". Diteruskan kembali ke QA Penilai (${qaDisplayName}).`,
          });
        }

        if (keputusanAkhirData) {
          historyLogs.push({
            timestamp: `${tanggalSampling} 10:00:00`,
            actor: qaDisplayName,
            role: 'Quality Assurance',
            action: `Keputusan akhir sanggahan: ${keputusanAkhirData.statusPutusan.replace('_', ' ')}`,
            note: `Nilai akhir resmi: ${keputusanAkhirData.nilaiAkhir}. Catatan QA: "${keputusanAkhirData.catatanPutusanQA}". Nilai masuk ke Petugas (${petugasDisplayName}) dan Team Leader (${petugasTeam}).`,
          });
        } else if (resolvedStatus === 'SELESAI_DITERIMA') {
          historyLogs.push({
            timestamp: `${tanggalSampling} 10:00:00`,
            actor: petugasDisplayName,
            role: 'Petugas',
            action: 'Menerima dan menyetujui hasil sampling',
            note: `Petugas (${petugasDisplayName}) menyetujui hasil nilai akhir ${nilaiFinal}.`,
          });
        }

        const newEval: SamplingEvaluation = {
          id: samplingId,
          nomorTiket,
          ticket,
          qaId: qaObj?.id || 'qa-imported',
          qaName: qaDisplayName,
          petugasTeam,
          tanggalSampling,
          sampledAt,
          sampledAtMs,
          ...(resolvedStatus === 'MENUNGGU_REVIEW_PETUGAS' ? { rebuttalBaseDate: uploadTodayStr } : {}),
          scores,
          nilaiAwal,
          catatanAwalQA: catatan,
          status: resolvedStatus,
          ...(sanggahanData ? { sanggahan: sanggahanData } : {}),
          ...(keputusanAkhirData ? { keputusanAkhir: keputusanAkhirData } : {}),
          nilaiFinal,
          isCalibrated: false,
          history: historyLogs,
        };

        newEvaluations.push(newEval);
        newTickets.push(ticket);
      }

      const totalSkippedDup = skippedExistingCount + skippedDuplicateInFileCount;

      if (newEvaluations.length === 0) {
        onProgress?.(100, 'Pengecekan selesai.');
        if (totalSkippedDup > 0) {
          return {
            success: true,
            count: 0,
            message: `Tidak ada data baru yang ditambahkan karena seluruh ${totalSkippedDup} nomor tiket pada berkas Excel sudah ada/sudah pernah disampling sebelumnya. Data yang sudah disampling tetap dipertahankan tanpa duplikasi.`,
          };
        }
        return { success: false, message: 'Tidak ada baris data valid yang ditemukan pada file Excel.' };
      }

      onProgress?.(88, `Menyimpan ${newEvaluations.length} data baru & menjaga data sampling sebelumnya...`);
      await yieldFrame();

      // Merge cleanly: keep ALL existing sampled evaluations intact + append new non-duplicate evaluations
      const updatedEvals = sortEvaluationsBySamplingDateDesc([
        ...baseEvaluations,
        ...newEvaluations,
      ]);

      const allUpdatedTickets = deduplicateTicketsPrioritizingSampled(
        [...baseTickets, ...newTickets],
        updatedEvals,
        localDeletes
      ).tickets;

      const updatedUserById = new Map(updatedUsersToSave.map((u) => [u.id, u]));
      const mergedExistingUsers = users.map((u) => updatedUserById.get(u.id) || u);
      const allUpdatedUsers = newUsersToSave.length > 0 ? [...mergedExistingUsers, ...newUsersToSave] : mergedExistingUsers;
      const usersToPersistFirestore = [...newUsersToSave, ...updatedUsersToSave];

      const now = formatJakartaTime(new Date());
      const syncRevision = Date.now();
      safeStorage.setItem(STORAGE_KEYS.SYNC_REV, String(syncRevision));
      lastFirebaseRevisionRef.current = syncRevision;
      lastServerRevisionRef.current = syncRevision;
      hasFirebaseTicketsHydratedRef.current = true;

      const dates = allUpdatedTickets.map((t: Ticket) => t.tanggalTiket).filter(Boolean).sort();
      const minDate = dates[0] || '';
      const maxDate = dates[dates.length - 1] || '';
      const computedDateRange = minDate && maxDate ? (minDate === maxDate ? minDate : `${minDate} s.d. ${maxDate}`) : 'Semua Periode';
      const newConfig: GoogleSheetConfig = {
        ...latestSheetConfigRef.current,
        url: `Upload Excel: ${file.name}`,
        lastSyncedAt: now,
        autoSync: false,
        totalSyncedRows: allUpdatedTickets.length,
        totalEvaluations: updatedEvals.length,
        totalCalibrations: latestCalibrationsRef.current.length,
        status: 'success',
        dateRange: computedDateRange,
        syncMode: 'append_data',
        syncRevision,
        syncedBy: currentUser?.name || currentUser?.username || 'QA',
      };

      // 1. Update local React state, localStorage, and local upsert guard immediately (protects against onSnapshot overwrites)
      recordLocalEvalUpsertsBatch(newEvaluations);

      latestEvaluationsRef.current = updatedEvals;
      setEvaluations(updatedEvals);
      safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(updatedEvals));

      latestTicketsRef.current = allUpdatedTickets;
      setTickets(allUpdatedTickets);
      safeStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(allUpdatedTickets));

      latestSheetConfigRef.current = newConfig;
      setSheetConfig(newConfig);
      setFilters((prev) => ({ ...prev, periode: 'all' }));
      safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(newConfig));

      if (usersToPersistFirestore.length > 0) {
        setUsers(allUpdatedUsers);
        safeStorage.setItem(STORAGE_KEYS.USERS_LIST, JSON.stringify(allUpdatedUsers));
      }

      onProgress?.(92, 'Menyimpan data ke server aplikasi...');

      // 2. Persist merged state to Express server DB reliably (with chunked /merge-local fallback if full payload fails)
      let serverSaved = false;
      try {
        const syncRes = await callServerApi(
          '/sync-state',
          'POST',
          {
            state: {
              evaluations: updatedEvals,
              tickets: allUpdatedTickets,
              sheetConfig: newConfig,
              ...(usersToPersistFirestore.length > 0 ? { users: allUpdatedUsers } : {}),
            },
          },
          25000
        );
        if (syncRes && syncRes.success) {
          serverSaved = true;
          if (syncRes.db) {
            applyServerDb(syncRes.db);
          }
        }
      } catch (srvErr) {
        console.warn('Server sync-state error during import evaluations:', srvErr);
      }

      if (!serverSaved) {
        try {
          if (usersToPersistFirestore.length > 0) {
            await callServerApi('/users', 'POST', { users: allUpdatedUsers }, 15000);
          }
          const CHUNK = 80;
          let allChunksOk = true;
          for (let i = 0; i < newEvaluations.length; i += CHUNK) {
            const chunk = newEvaluations.slice(i, i + CHUNK);
            const mergeRes = await callServerApi(
              '/merge-local',
              'POST',
              { evaluations: chunk },
              20000
            );
            if (!mergeRes || !mergeRes.success) {
              allChunksOk = false;
            }
          }
          serverSaved = allChunksOk;
        } catch (mergeErr) {
          console.warn('Server merge-local fallback error during import evaluations:', mergeErr);
        }
      }

      onProgress?.(97, 'Menyimpan ke database cloud...');

      // 3. Persist to Firestore with bounded timeout; avoid rewriting ticket chunks unless new ticket rows were added
      let firestoreSaved = false;
      if (!firestoreQuotaExceededGlobal) {
        try {
          const existingTicketKeySet = new Set(
            baseTickets.map((t) => normalizeTicketNumberKey(t.nomorTiket)).filter(Boolean)
          );
          const hasUnseenTickets = newTickets.some((t) => {
            const k = normalizeTicketNumberKey(t.nomorTiket);
            return k && !existingTicketKeySet.has(k);
          });

          const firestoreWork = (async () => {
            if (usersToPersistFirestore.length > 0 && !firestoreQuotaExceededGlobal) {
              const uRes = await batchSetDocs(
                usersToPersistFirestore.map((u) => ({ path: 'users', id: u.id, data: u }))
              );
              if (uRes.quotaExceeded) return false;
            }
            if (newEvaluations.length > 0 && !firestoreQuotaExceededGlobal) {
              const eRes = await batchSetDocs(
                newEvaluations.map((ev) => ({ path: 'evaluations', id: ev.id, data: ev }))
              );
              if (eRes.quotaExceeded) return false;
            }
            if (hasUnseenTickets && !firestoreQuotaExceededGlobal) {
              const tRes = await saveTicketsToFirestore(allUpdatedTickets, now, syncRevision);
              if (tRes.quotaExceeded) return false;
            }
            if (!firestoreQuotaExceededGlobal) {
              await safeSetDoc(doc(db, 'config', 'sheetConfig'), newConfig);
            }
            return !firestoreQuotaExceededGlobal;
          })();

          const timeoutRes = await Promise.race([
            firestoreWork.then((ok) => (ok ? 'ok' : 'quota')),
            new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 8000)),
          ]);
          if (timeoutRes === 'timeout') {
            notifyQuotaExceeded(true);
          }
          firestoreSaved = timeoutRes === 'ok';
          if (firestoreSaved) {
            lastFirebaseConfigRevRef.current = syncRevision;
            clearLocalEvalUpsertsBatch(newEvaluations.map((ev) => ev.id));
          }
        } catch (fsErr: any) {
          if (isQuotaError(fsErr)) {
            notifyQuotaExceeded(true);
          }
          console.warn('Firestore sync deferred during Excel import:', fsErr);
        }
      }

      const rebuttableCount = newEvaluations.filter(
        (ev) => ev.status === 'MENUNGGU_REVIEW_PETUGAS'
      ).length;

      onProgress?.(100, `Berhasil mengimpor ${newEvaluations.length} data.`);

      const skippedSuffix =
        totalSkippedDup > 0
          ? ` ${totalSkippedDup} baris dengan nomor tiket yang sudah ada dilewati agar tidak terduplikasi.`
          : '';
      const storageSuffix = firestoreSaved && serverSaved
        ? 'Data tersimpan di server aplikasi & Firebase (data sampling tanggal sebelumnya tetap aman).'
        : serverSaved
          ? 'Data tersimpan aman di server aplikasi & penyimpanan lokal (data sampling tanggal sebelumnya tetap dipertahankan).'
          : firestoreSaved
            ? 'Data tersimpan di Firebase (sinkronisasi server lokal tertunda).'
            : 'Data tersimpan di penyimpanan lokal browser; server aplikasi sedang tidak merespons sehingga belum tercatat di database server.';

      return {
        success: true,
        message:
          rebuttableCount > 0
            ? `Berhasil mengimpor ${newEvaluations.length} data baru dari Excel (${rebuttableCount} diteruskan ke Inbox Petugas & Team Leader).${skippedSuffix} ${storageSuffix}`
            : `Berhasil mengimpor ${newEvaluations.length} data riwayat dan nilai akhir dari Excel.${skippedSuffix} ${storageSuffix}`,
        count: newEvaluations.length,
      };
    } catch (err: any) {
      console.error('Import evaluations error:', err);
      return { success: false, message: err?.message || 'Gagal membaca atau memproses berkas Excel.' };
    }
  };

  // Petugas Action: Accept Score
  const submitPetugasAcceptance = (evaluationId: string) => {
    const nowStr = formatJakartaTime(new Date(), 'datetime');
    const sourceList = latestEvaluationsRef.current.length > 0 ? latestEvaluationsRef.current : evaluations;
    const existingItem = sourceList.find((item) => item.id === evaluationId);
    if (!existingItem) return;
    const updatedTarget: SamplingEvaluation = {
      ...existingItem,
      status: 'SELESAI_DITERIMA',
      history: [
        ...existingItem.history,
        {
          timestamp: nowStr,
          actor: currentUser?.name || '',
          role: 'Petugas',
          action: 'Menerima dan menyetujui hasil sampling',
          note: `Petugas menyetujui nilai akhir ${existingItem.nilaiFinal} tanpa sanggahan. Tercatat ke Team Leader (${existingItem.petugasTeam || 'TIM'}).`,
        },
      ],
    };
    const nextEvals = sourceList.map((item) => (item.id === evaluationId ? updatedTarget : item));
    latestEvaluationsRef.current = nextEvals;
    safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(nextEvals));
    setEvaluations(nextEvals);
    const evalSyncRev = Date.now();
    lastFirebaseRevisionRef.current = evalSyncRev;
    const updatedCfg: GoogleSheetConfig = {
      ...latestSheetConfigRef.current,
      syncRevision: evalSyncRev,
    };
    latestSheetConfigRef.current = updatedCfg;
    setSheetConfig(updatedCfg);
    safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(updatedCfg));
    if (firestoreQuotaExceededGlobal) {
      recordLocalEvalUpsert(updatedTarget);
    }
    callServerApi('/update-evaluation', 'POST', { evaluationId: updatedTarget.id, updates: updatedTarget }).then(
      (srvRes) => {
        if (!srvRes) recordLocalEvalUpsert(updatedTarget);
      }
    );
    if (!firestoreQuotaExceededGlobal) {
      safeSetDoc(doc(db, 'evaluations', toSafeDocId(updatedTarget.id)), updatedTarget).then((res) => {
        if (res.quotaExceeded || firestoreQuotaExceededGlobal) {
          recordLocalEvalUpsert(updatedTarget);
          callServerApi('/merge-local', 'POST', { evaluations: [updatedTarget] });
        }
      });
    }
  };

  // Petugas Action: Submit Rebuttal
  const submitPetugasSanggahan = (evaluationId: string, sanggahan: SanggahanData) => {
    const nowStr = formatJakartaTime(new Date(), 'datetime');
    const sourceList = latestEvaluationsRef.current.length > 0 ? latestEvaluationsRef.current : evaluations;
    const existingItem = sourceList.find((item) => item.id === evaluationId);
    if (!existingItem) return;
    const updatedTarget: SamplingEvaluation = {
      ...existingItem,
      status: 'PROSES_SANGGAHAN',
      sanggahan,
      history: [
        ...existingItem.history,
        {
          timestamp: nowStr,
          actor: currentUser?.name || '',
          role: 'Petugas',
          action: 'Mengajukan sanggahan penilaian mutu',
          note: `Alasan: "${sanggahan.alasanSanggahan}". Usulan nilai: ${sanggahan.usulanNilai || '-'}. Diteruskan kembali ke QA Penilai (${existingItem.qaName}).`,
        },
      ],
    };
    const nextEvals = sourceList.map((item) => (item.id === evaluationId ? updatedTarget : item));
    latestEvaluationsRef.current = nextEvals;
    safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(nextEvals));
    setEvaluations(nextEvals);
    const evalSyncRev = Date.now();
    lastFirebaseRevisionRef.current = evalSyncRev;
    const updatedCfg: GoogleSheetConfig = {
      ...latestSheetConfigRef.current,
      syncRevision: evalSyncRev,
    };
    latestSheetConfigRef.current = updatedCfg;
    setSheetConfig(updatedCfg);
    safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(updatedCfg));
    if (firestoreQuotaExceededGlobal) {
      recordLocalEvalUpsert(updatedTarget);
    }
    callServerApi('/update-evaluation', 'POST', { evaluationId: updatedTarget.id, updates: updatedTarget }).then(
      (srvRes) => {
        if (!srvRes) recordLocalEvalUpsert(updatedTarget);
      }
    );
    if (!firestoreQuotaExceededGlobal) {
      safeSetDoc(doc(db, 'evaluations', toSafeDocId(updatedTarget.id)), updatedTarget).then((res) => {
        if (res.quotaExceeded || firestoreQuotaExceededGlobal) {
          recordLocalEvalUpsert(updatedTarget);
          callServerApi('/merge-local', 'POST', { evaluations: [updatedTarget] });
        }
      });
    }
  };

  // QA Action: Final Decision
  const submitQaKeputusanAkhir = (evaluationId: string, keputusan: KeputusanAkhirData) => {
    const nowStr = formatJakartaTime(new Date(), 'datetime');
    const sourceList = latestEvaluationsRef.current.length > 0 ? latestEvaluationsRef.current : evaluations;
    const existingItem = sourceList.find((item) => item.id === evaluationId);
    if (!existingItem) return;
    const updatedTarget: SamplingEvaluation = {
      ...existingItem,
      status: 'KEPUTUSAN_AKHIR',
      keputusanAkhir: keputusan,
      nilaiFinal: keputusan.nilaiAkhir,
      scores: keputusan.finalScores.length > 0 ? keputusan.finalScores : existingItem.scores,
      history: [
        ...existingItem.history,
        {
          timestamp: nowStr,
          actor: currentUser?.name || '',
          role: 'Quality Assurance',
          action: `Keputusan akhir sanggahan: ${keputusan.statusPutusan.replace('_', ' ')}`,
          note: `Nilai akhir resmi: ${keputusan.nilaiAkhir}. Catatan QA: "${keputusan.catatanPutusanQA}". Nilai masuk ke Petugas (${existingItem.ticket.namaPetugas}) dan Team Leader (${existingItem.petugasTeam || 'TIM'}).`,
        },
      ],
    };
    const nextEvals = sourceList.map((item) => (item.id === evaluationId ? updatedTarget : item));
    latestEvaluationsRef.current = nextEvals;
    safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(nextEvals));
    setEvaluations(nextEvals);
    const evalSyncRev = Date.now();
    lastFirebaseRevisionRef.current = evalSyncRev;
    const updatedCfg: GoogleSheetConfig = {
      ...latestSheetConfigRef.current,
      syncRevision: evalSyncRev,
    };
    latestSheetConfigRef.current = updatedCfg;
    setSheetConfig(updatedCfg);
    safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(updatedCfg));
    if (firestoreQuotaExceededGlobal) {
      recordLocalEvalUpsert(updatedTarget);
    }
    callServerApi('/update-evaluation', 'POST', { evaluationId: updatedTarget.id, updates: updatedTarget }).then(
      (srvRes) => {
        if (!srvRes) recordLocalEvalUpsert(updatedTarget);
      }
    );
    if (!firestoreQuotaExceededGlobal) {
      safeSetDoc(doc(db, 'evaluations', toSafeDocId(updatedTarget.id)), updatedTarget).then((res) => {
        if (res.quotaExceeded || firestoreQuotaExceededGlobal) {
          recordLocalEvalUpsert(updatedTarget);
          callServerApi('/merge-local', 'POST', { evaluations: [updatedTarget] });
        }
      });
    }
  };

  // CALIBRATION MODULE HANDLERS (Admin & Pusat)
  // Tickets sampled by QA that have NOT been calibrated yet (only 1 calibration per sample allowed)
  const uncalibratedEvaluations = useMemo(() => {
    return evaluations.filter((e) => !e.isCalibrated);
  }, [evaluations]);

  const createCalibration = ({
    samplingEvaluation,
    scores,
    catatanKalibrasi,
  }: {
    samplingEvaluation: SamplingEvaluation;
    scores: IndicatorScore[];
    catatanKalibrasi: string;
  }): CalibrationRecord => {
    const totalBobot = indicators.reduce((acc, i) => acc + (Number(i.bobot) || 0), 0) || 100;
    const weightedSum = scores.reduce((acc, s) => {
      const ind = indicators.find((i) => i.id === s.indicatorId);
      return acc + (s.score * (ind?.bobot || 0));
    }, 0);
    const nilaiKalibrasi = Math.round((weightedSum / totalBobot) * 10) / 10;

    const nilaiQA = samplingEvaluation.nilaiAwal; // perbandingan terhadap nilai sampling QA
    const selisihNilai = Math.round(Math.abs(nilaiQA - nilaiKalibrasi) * 10) / 10;
    
    // Persentase kesesuaian / perbandingan nilai QA terhadap nilai Kalibrator:
    const persentase = Math.max(0, Math.min(100, Math.round((1 - selisihNilai / Math.max(nilaiKalibrasi, 1)) * 1000) / 10));

    const calId = `CAL-${Date.now().toString().slice(-6)}`;
    const nowDateStr = formatJakartaTime(new Date(), 'date');
    const nowDateTimeStr = formatJakartaTime(new Date(), 'datetime');

    const newCalibration: CalibrationRecord = {
      id: calId,
      samplingEvaluationId: samplingEvaluation.id,
      nomorTiket: samplingEvaluation.nomorTiket,
      ticket: samplingEvaluation.ticket,
      qaId: samplingEvaluation.qaId,
      qaName: samplingEvaluation.qaName,
      nilaiSamplingQA: nilaiQA,
      scoresQA: samplingEvaluation.scores,
      calibratorId: currentUser?.id || '',
      calibratorName: currentUser?.name || '',
      calibratorRole: (currentUser?.role as 'admin' | 'pusat') || 'admin',
      tanggalKalibrasi: nowDateStr,
      scoresKalibrasi: scores,
      nilaiKalibrasi,
      persentaseKesesuaian: persentase,
      selisihNilai,
      catatanKalibrasi,
    };

    const updatedEval = {
      ...samplingEvaluation,
      isCalibrated: true,
      calibrationId: calId,
      calibratedBy: {
        id: currentUser?.id || '',
        name: currentUser?.name || '',
        role: (currentUser?.role as 'admin' | 'pusat') || 'admin',
        tanggal: nowDateStr,
        nilaiKalibrasi,
        kesesuaian: persentase,
      },
      history: [
        ...samplingEvaluation.history,
        {
          timestamp: nowDateTimeStr,
          actor: currentUser?.name || '',
          role: currentUser?.role === 'admin' ? ('Administrator' as const) : ('Pimpinan Pusat' as const),
          action: 'Melakukan uji sampling kalibrasi mutu',
          note: `Nilai Kalibrasi: ${nilaiKalibrasi}. Kesesuaian mutu: ${persentase}%. Terkunci maksimal 1 kali kalibrasi dan masuk ke history kalibrasi.`,
        },
      ],
    };

    const nextEvals = evaluations.map((e) =>
      e.id === samplingEvaluation.id ? updatedEval : e
    );
    const nextCals = [newCalibration, ...calibrations];

    latestEvaluationsRef.current = nextEvals;
    latestCalibrationsRef.current = nextCals;
    setEvaluations(nextEvals);
    setCalibrations(nextCals);
    safeStorage.setItem(STORAGE_KEYS.EVALUATIONS, JSON.stringify(nextEvals));
    safeStorage.setItem(STORAGE_KEYS.CALIBRATIONS, JSON.stringify(nextCals));

    const calSyncRev = Date.now();
    lastFirebaseRevisionRef.current = calSyncRev;
    const updatedCfg: GoogleSheetConfig = {
      ...latestSheetConfigRef.current,
      totalSyncedRows: latestTicketsRef.current.length,
      totalEvaluations: nextEvals.length,
      totalCalibrations: nextCals.length,
      syncRevision: calSyncRev,
    };
    latestSheetConfigRef.current = updatedCfg;
    setSheetConfig(updatedCfg);
    safeStorage.setItem(STORAGE_KEYS.SHEET, JSON.stringify(updatedCfg));

    if (firestoreQuotaExceededGlobal) {
      recordLocalCalUpsert(newCalibration);
      recordLocalEvalUpsert(updatedEval);
    }
    callServerApi('/calibration', 'POST', { calibration: newCalibration }).then((srvRes) => {
      if (!srvRes) {
        recordLocalCalUpsert(newCalibration);
        recordLocalEvalUpsert(updatedEval);
      }
    });
    if (!firestoreQuotaExceededGlobal) {
      safeSetDoc(doc(db, 'calibrations', toSafeDocId(newCalibration.id)), newCalibration).then(async (res) => {
        if (res.quotaExceeded || firestoreQuotaExceededGlobal) {
          recordLocalCalUpsert(newCalibration);
          recordLocalEvalUpsert(updatedEval);
          callServerApi('/merge-local', 'POST', {
            calibrations: [newCalibration],
            evaluations: [updatedEval],
          });
          return;
        }
        const evalRes = await safeSetDoc(doc(db, 'evaluations', toSafeDocId(updatedEval.id)), updatedEval);
        if (evalRes.quotaExceeded || firestoreQuotaExceededGlobal) {
          recordLocalCalUpsert(newCalibration);
          recordLocalEvalUpsert(updatedEval);
          callServerApi('/merge-local', 'POST', {
            calibrations: [newCalibration],
            evaluations: [updatedEval],
          });
        }
      });
    }

    return newCalibration;
  };

  // Filtered Calibrations
  const filteredCalibrations = useMemo(() => {
    return calibrations.filter((c) => {
      if (calibrationFilters.namaPetugas !== 'all') {
        const matchesPetugas = c.ticket.namaPetugas === calibrationFilters.namaPetugas;
        const matchesQA = c.qaName === calibrationFilters.namaPetugas;
        if (!matchesPetugas && !matchesQA) return false;
      }
      if (calibrationFilters.kategori !== 'all' && c.ticket.kategori !== calibrationFilters.kategori) {
        return false;
      }
      if (calibrationFilters.pokokMasalah !== 'all' && c.ticket.pokokMasalah !== calibrationFilters.pokokMasalah) {
        return false;
      }
      if (calibrationFilters.topikMasalah !== 'all' && c.ticket.topikMasalah !== calibrationFilters.topikMasalah) {
        return false;
      }
      if (calibrationFilters.periode !== 'all') {
        const calDate = new Date(c.tanggalKalibrasi);
        const today = new Date();
        if (calibrationFilters.periode === 'today') {
          const cDay = calDate.toISOString().slice(0, 10);
          const nowDay = today.toISOString().slice(0, 10);
          if (cDay !== nowDay) return false;
        } else if (calibrationFilters.periode === '7days') {
          const diffDays = (today.getTime() - calDate.getTime()) / (1000 * 3600 * 24);
          if (diffDays > 7 || diffDays < 0) return false;
        } else if (calibrationFilters.periode === '30days') {
          const diffDays = (today.getTime() - calDate.getTime()) / (1000 * 3600 * 24);
          if (diffDays > 30 || diffDays < 0) return false;
        }
      }
      return true;
    });
  }, [calibrations, calibrationFilters]);

  const agentTeamMap = useMemo(() => buildAgentTeamMap(users), [users]);

  // Counters for UI Badges
  const pendingPetugasCount = useMemo(() => {
    if (!currentUser) return 0;
    return evaluations.filter((e) => {
      if (e.status !== 'MENUNGGU_REVIEW_PETUGAS') return false;
      if (currentUser.role === 'petugas') {
        return e.ticket.namaPetugas.trim().toLowerCase() === currentUser.name.trim().toLowerCase();
      }
      if (currentUser.role === 'team_leader') {
        return isAgentInTeam(e.ticket.namaPetugas, e.petugasTeam, currentUser.team, agentTeamMap);
      }
      return true;
    }).length;
  }, [evaluations, currentUser, agentTeamMap]);

  const pendingQaRebuttalCount = useMemo(() => {
    if (!currentUser) return 0;
    return evaluations.filter((e) => {
      if (e.status !== 'PROSES_SANGGAHAN') return false;
      if (currentUser.role === 'qa') {
        return (
          e.qaId === currentUser.id ||
          e.qaName.trim().toLowerCase() === currentUser.name.trim().toLowerCase()
        );
      }
      return true;
    }).length;
  }, [evaluations, currentUser]);

  // Filtered Tickets
  const filteredTickets = useMemo(() => {
    return tickets.filter((t) => {
      if (currentUser?.role === 'team_leader') {
        if (!isAgentInTeam(t.namaPetugas, undefined, currentUser.team, agentTeamMap)) {
          return false;
        }
      }
      if (filters.namaPetugas !== 'all' && t.namaPetugas !== filters.namaPetugas) {
        return false;
      }
      if (filters.kategori !== 'all' && t.kategori !== filters.kategori) {
        return false;
      }
      if (filters.periode !== 'all') {
        const ticketDate = new Date(t.tanggalTiket);
        const today = new Date();
        if (filters.periode === 'today') {
          const tDay = ticketDate.toISOString().slice(0, 10);
          const nowDay = today.toISOString().slice(0, 10);
          if (tDay !== nowDay) return false;
        } else if (filters.periode === '7days') {
          const diffDays = (today.getTime() - ticketDate.getTime()) / (1000 * 3600 * 24);
          if (diffDays > 7 || diffDays < 0) return false;
        } else if (filters.periode === '30days') {
          const diffDays = (today.getTime() - ticketDate.getTime()) / (1000 * 3600 * 24);
          if (diffDays > 30 || diffDays < 0) return false;
        }
      }
      return true;
    });
  }, [tickets, filters, currentUser, agentTeamMap]);

  // Filtered Evaluations
  const filteredEvaluations = useMemo(() => {
    return evaluations.filter((e) => {
      if (currentUser?.role === 'team_leader') {
        if (!isAgentInTeam(e.ticket.namaPetugas, e.petugasTeam, currentUser.team, agentTeamMap)) {
          return false;
        }
      }
      if (filters.namaPetugas !== 'all' && e.ticket.namaPetugas !== filters.namaPetugas) {
        return false;
      }
      if (filters.kategori !== 'all' && e.ticket.kategori !== filters.kategori) {
        return false;
      }
      if (filters.status !== 'all' && e.status !== filters.status) {
        return false;
      }
      if (filters.periode !== 'all') {
        const evalDate = new Date(e.tanggalSampling);
        const today = new Date();
        if (filters.periode === 'today') {
          const eDay = evalDate.toISOString().slice(0, 10);
          const nowDay = today.toISOString().slice(0, 10);
          if (eDay !== nowDay) return false;
        } else if (filters.periode === '7days') {
          const diffDays = (today.getTime() - evalDate.getTime()) / (1000 * 3600 * 24);
          if (diffDays > 7 || diffDays < 0) return false;
        } else if (filters.periode === '30days') {
          const diffDays = (today.getTime() - evalDate.getTime()) / (1000 * 3600 * 24);
          if (diffDays > 30 || diffDays < 0) return false;
        }
      }
      return true;
    });
  }, [evaluations, filters, currentUser, agentTeamMap]);

  // Clear all default/stored tickets, evaluations, and calibrations
  const clearAllData = () => {
    const syncRevision = Date.now();
    const clearedConfig: GoogleSheetConfig = {
      url: null,
      autoSync: false,
      totalSyncedRows: 0,
      totalEvaluations: 0,
      totalCalibrations: 0,
      status: 'cleared',
      syncRevision,
    };
    latestTicketsRef.current = [];
    latestEvaluationsRef.current = [];
    latestCalibrationsRef.current = [];
    latestSheetConfigRef.current = clearedConfig;

    setTickets([]);
    setEvaluations([]);
    setCalibrations([]);
    setUsers([]);
    setSheetConfig(clearedConfig);
    safeStorage.removeItem(STORAGE_KEYS.TICKETS);
    safeStorage.removeItem(STORAGE_KEYS.EVALUATIONS);
    safeStorage.removeItem(STORAGE_KEYS.CALIBRATIONS);
    safeStorage.removeItem(STORAGE_KEYS.USERS_LIST);
    safeStorage.removeItem(STORAGE_KEYS.SHEET);
    safeStorage.removeItem(LOCAL_EVAL_UPSERTS_KEY);
    safeStorage.removeItem(LOCAL_EVAL_DELETES_KEY);
    safeStorage.removeItem(LOCAL_CAL_UPSERTS_KEY);
    safeStorage.setItem(STORAGE_KEYS.SYNC_REV, String(syncRevision));
    lastFirebaseRevisionRef.current = syncRevision;
    hasFirebaseTicketsHydratedRef.current = true;
    if (!firestoreQuotaExceededGlobal) {
      saveTicketsToFirestore([], formatJakartaTime(new Date()), syncRevision).then((res) => {
        if (!res.quotaExceeded && !firestoreQuotaExceededGlobal) {
          safeSetDoc(doc(db, 'config', 'sheetConfig'), clearedConfig);
        }
      });
    }
    callServerApi('/sync-state', 'POST', {
      state: { tickets: [], evaluations: [], calibrations: [], sheetConfig: clearedConfig },
    });
  };

  return (
    <AppContext.Provider
      value={{
        currentUser,
        setCurrentUser,
        login,
        logout,
        switchRole,
        sessionExpiresAt,
        sessionExpiredMessage,
        clearSessionExpiredMessage,
        users,
        addUser,
        updateUser,
        deleteUser,
        resetUsersToDefault,
        changePassword,
        indicators,
        addIndicator,
        updateIndicator,
        updateMultipleIndicators,
        updateAllIndicatorsNilaiPercentages,
        applyStandardSopWeights,
        deleteIndicator,
        resetIndicators,
        totalIndicatorWeight,
        tickets,
        sheetConfig,
        isHydratingRemoteSync,
        syncGoogleSheet,
        importExcelFile,
        loadSampleSheetData,
        importCSVText,
        importEvaluationsFromExcel,
        clearSyncedData,
        deduplicateExistingTickets,
        syncFirebaseCloudData,
        syncFromRemoteConfig,
        isFirebaseSyncing,
        bulkUsersCreate,
        handleBulkCreate,
        clearAllData,
        evaluations,
        createSamplingEvaluation,
        evaluateTicketWithAI,
        submitPetugasAcceptance,
        submitPetugasSanggahan,
        submitQaKeputusanAkhir,
        deleteEvaluationsByPeriod,
        resetSamplingEvaluation,
        calibrations,
        createCalibration,
        uncalibratedEvaluations,
        calibrationFilters,
        setCalibrationFilters,
        filteredCalibrations,
        filters,
        setFilters,
        samplingFilters,
        setSamplingFilters,
        resetSamplingFilters,
        filteredTickets,
        filteredEvaluations,
        pendingPetugasCount,
        pendingQaRebuttalCount,
        activeTab,
        setActiveTab,
        firestoreQuotaExceeded,
        isFirebaseConnected,
        firebaseError,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
