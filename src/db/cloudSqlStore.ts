import fs from 'fs';
import path from 'path';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { sqlDb } from './index.ts';
import {
  appMeta,
  calibrations,
  evaluations,
  indicators,
  sheetSyncLogs,
  tickets,
  users,
} from './schema.ts';
import { formatJakartaTime, isRebuttalDeadlinePassedJakarta } from '../utils/dateUtils.ts';
import {
  CalibrationRecord,
  GoogleSheetConfig,
  Indicator,
  SamplingEvaluation,
  Ticket,
  User,
} from '../types/index.ts';
import { INITIAL_INDICATORS, INITIAL_USERS } from '../data/mockData.ts';
import {
  deduplicateEvaluationsByTicketNumber,
  deduplicateTicketsPrioritizingSampled,
} from '../utils/ticketDedupeUtils.ts';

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
  storageEngine?: 'cloud_sql';
}

export interface SheetSyncLogEntry {
  id: number;
  sourceName: string;
  sourceUrl: string | null;
  syncMode: string;
  rowCount: number;
  addedCount: number;
  syncedBy: string | null;
  createdAt: string;
}

const META_SERVER_STATE = 'server_state';
const META_SHEET_CONFIG = 'sheet_config';
const META_DELETED_EVAL_IDS = 'deleted_evaluation_ids';
const BATCH_SIZE = 500;

function sanitizePgText(val: unknown): string {
  return String(val ?? '').replace(/\u0000/g, '');
}

let migrationPromise: Promise<void> | null = null;
let migrationVerified = false;
let readEpoch = 0;
let inFlightDbLoad: { epoch: number; promise: Promise<ServerDatabase> } | null = null;

function isTransientPgError(err: unknown): boolean {
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } } | null;
  const code = String(e?.code || e?.cause?.code || '');
  const msg = String(e?.message || e?.cause?.message || '').toLowerCase();
  if (
    ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', '57P01', '57P02', '57P03', '08000', '08003', '08006'].includes(
      code
    )
  ) {
    return true;
  }
  return (
    msg.includes('connection terminated unexpectedly') ||
    msg.includes('connection terminated due to connection timeout') ||
    msg.includes('timeout expired') ||
    msg.includes('socket hang up') ||
    msg.includes('server closed the connection unexpectedly')
  );
}

async function withTransientRetry<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    if (!isTransientPgError(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, 250));
    return operation();
  }
}

function wrapDbError(context: string, publicMessage: string, error: unknown): Error {
  console.error(`[CloudSQL] ${context}:`, error);
  return new Error(publicMessage, { cause: error });
}

function normTicketKey(no: unknown): string {
  return String(no ?? '').trim().toLowerCase();
}

function sanitizeRating(val: unknown): number | null {
  if (val === undefined || val === null || val === '') return null;
  const num = typeof val === 'number' ? val : Number(String(val).replace(',', '.').trim());
  if (Number.isNaN(num) || num < 1 || num > 5) return null;
  return Math.round(num * 10) / 10;
}

export function ensureSampledTicketsFromEvaluations(
  ticketList: Ticket[],
  evalList: SamplingEvaluation[],
  deletedIds?: Set<string>
): Ticket[] {
  const seen = new Set<string>();
  const result = ticketList.map((t) => {
    const k = normTicketKey(t.nomorTiket);
    if (k) seen.add(k);
    return t;
  });

  for (const ev of evalList) {
    if (!ev?.id) continue;
    if (deletedIds && deletedIds.has(ev.id)) continue;
    const rawNo = String(ev.nomorTiket || ev.ticket?.nomorTiket || '').trim();
    const k = normTicketKey(rawNo);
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

function defaultSheetConfig(): GoogleSheetConfig {
  return {
    url: null,
    autoSync: false,
    totalSyncedRows: 0,
    totalEvaluations: 0,
    totalCalibrations: 0,
    status: 'idle',
  };
}

function mapUserToRow(u: User, sortOrder: number) {
  return {
    id: String(u.id).trim(),
    username: String(u.username || '').trim(),
    name: String(u.name || '').trim(),
    role: String(u.role || 'petugas'),
    email: String(u.email || '').trim(),
    avatar: u.avatar ?? null,
    division: u.division ?? null,
    nip: u.nip ?? null,
    password: u.password ?? null,
    team: u.team ?? null,
    sortOrder,
    updatedAt: new Date(),
  };
}

function mapRowToUser(r: typeof users.$inferSelect): User {
  const user: User = {
    id: r.id,
    username: r.username,
    name: r.name,
    role: r.role as User['role'],
    email: r.email,
  };
  if (r.avatar) user.avatar = r.avatar;
  if (r.division) user.division = r.division;
  if (r.nip) user.nip = r.nip;
  if (r.password) user.password = r.password;
  if (r.team) user.team = r.team;
  return user;
}

function mapIndicatorToRow(ind: Indicator, sortOrder: number) {
  return {
    id: String(ind.id).trim(),
    nomorSop: typeof ind.nomorSOP === 'number' ? ind.nomorSOP : null,
    nama: String(ind.nama || '').trim(),
    deskripsi: String(ind.deskripsi || ''),
    bobot: Math.round(Number(ind.bobot) || 0),
    skalaMin: typeof ind.skalaMin === 'number' ? ind.skalaMin : null,
    skalaMax: typeof ind.skalaMax === 'number' ? ind.skalaMax : null,
    kriteriaContoh: Array.isArray(ind.kriteriaContoh) ? ind.kriteriaContoh : null,
    pilihanNilai: Array.isArray(ind.pilihanNilai) ? ind.pilihanNilai : null,
    sortOrder,
    updatedAt: new Date(),
  };
}

function mapRowToIndicator(r: typeof indicators.$inferSelect): Indicator {
  const ind: Indicator = {
    id: r.id,
    nama: r.nama,
    deskripsi: r.deskripsi,
    bobot: r.bobot,
  };
  if (typeof r.nomorSop === 'number') ind.nomorSOP = r.nomorSop;
  if (typeof r.skalaMin === 'number') ind.skalaMin = r.skalaMin;
  if (typeof r.skalaMax === 'number') ind.skalaMax = r.skalaMax;
  if (Array.isArray(r.kriteriaContoh)) ind.kriteriaContoh = r.kriteriaContoh as string[];
  if (Array.isArray(r.pilihanNilai)) {
    ind.pilihanNilai = r.pilihanNilai as Indicator['pilihanNilai'];
  }
  return ind;
}

function mapTicketToRow(t: Ticket) {
  return {
    nomorTiket: sanitizePgText(t.nomorTiket).trim(),
    tanggalTiket: sanitizePgText(t.tanggalTiket),
    kategori: sanitizePgText(t.kategori),
    pokokMasalah: sanitizePgText(t.pokokMasalah),
    topikMasalah: sanitizePgText(t.topikMasalah),
    isiKeluhan: sanitizePgText(t.isiKeluhan),
    isiJawaban: sanitizePgText(t.isiJawaban),
    rating: sanitizeRating(t.rating),
    namaPetugas: sanitizePgText(t.namaPetugas),
    interaksi: t.interaksi !== undefined && t.interaksi !== null ? sanitizePgText(t.interaksi) : null,
    sampled: Boolean(t.sampled),
    samplingId: t.samplingId ? sanitizePgText(t.samplingId) : null,
    updatedAt: new Date(),
  };
}

function mapRowToTicket(r: typeof tickets.$inferSelect): Ticket {
  const ticket: Ticket = {
    nomorTiket: r.nomorTiket,
    tanggalTiket: r.tanggalTiket,
    kategori: r.kategori,
    pokokMasalah: r.pokokMasalah,
    topikMasalah: r.topikMasalah,
    isiKeluhan: r.isiKeluhan,
    isiJawaban: r.isiJawaban,
    rating: r.rating !== null && r.rating !== undefined ? sanitizeRating(r.rating) : null,
    namaPetugas: r.namaPetugas,
    sampled: Boolean(r.sampled),
  };
  if (r.interaksi !== null && r.interaksi !== undefined) ticket.interaksi = r.interaksi;
  if (r.samplingId) ticket.samplingId = r.samplingId;
  return ticket;
}

function mapEvaluationToRow(ev: SamplingEvaluation) {
  return {
    id: String(ev.id).trim(),
    nomorTiket: String(ev.nomorTiket || ev.ticket?.nomorTiket || '').trim(),
    qaId: String(ev.qaId || ''),
    qaName: String(ev.qaName || ''),
    tanggalSampling: String(ev.tanggalSampling || ''),
    sampledAt: ev.sampledAt ?? null,
    sampledAtMs:
      typeof ev.sampledAtMs === 'number' && Number.isFinite(ev.sampledAtMs)
        ? Math.round(ev.sampledAtMs)
        : null,
    nilaiAwal: Number(ev.nilaiAwal) || 0,
    nilaiFinal: Number(ev.nilaiFinal) || 0,
    catatanAwalQa: String(ev.catatanAwalQA || ''),
    status: String(ev.status || 'MENUNGGU_REVIEW_PETUGAS'),
    isAiEvaluated: Boolean(ev.isAiEvaluated),
    isCalibrated: Boolean(ev.isCalibrated),
    calibrationId: ev.calibrationId ?? null,
    petugasTeam: ev.petugasTeam ?? null,
    rebuttalBaseDate: ev.rebuttalBaseDate ?? null,
    payload: ev,
    updatedAt: new Date(),
  };
}

function mapRowToEvaluation(r: typeof evaluations.$inferSelect): SamplingEvaluation {
  if (r.payload && typeof r.payload === 'object') {
    const ev = r.payload as SamplingEvaluation;
    return {
      ...ev,
      id: r.id,
      nomorTiket: r.nomorTiket || ev.nomorTiket,
      isCalibrated: Boolean(r.isCalibrated || ev.isCalibrated),
      ...(r.calibrationId ? { calibrationId: r.calibrationId } : {}),
    };
  }
  return {
    id: r.id,
    nomorTiket: r.nomorTiket,
    ticket: {
      nomorTiket: r.nomorTiket,
      tanggalTiket: r.tanggalSampling,
      kategori: 'Informasi',
      pokokMasalah: '',
      topikMasalah: '',
      isiKeluhan: '',
      isiJawaban: '',
      rating: null,
      namaPetugas: '',
      sampled: true,
      samplingId: r.id,
    },
    qaId: r.qaId,
    qaName: r.qaName,
    tanggalSampling: r.tanggalSampling,
    sampledAt: r.sampledAt ?? undefined,
    sampledAtMs: r.sampledAtMs ?? undefined,
    scores: [],
    nilaiAwal: r.nilaiAwal,
    nilaiFinal: r.nilaiFinal,
    catatanAwalQA: r.catatanAwalQa,
    isAiEvaluated: r.isAiEvaluated,
    isCalibrated: r.isCalibrated,
    calibrationId: r.calibrationId ?? undefined,
    petugasTeam: r.petugasTeam ?? undefined,
    rebuttalBaseDate: r.rebuttalBaseDate ?? undefined,
    status: r.status as SamplingEvaluation['status'],
    history: [],
  };
}

function mapCalibrationToRow(cal: CalibrationRecord) {
  return {
    id: String(cal.id).trim(),
    samplingEvaluationId: String(cal.samplingEvaluationId || ''),
    nomorTiket: String(cal.nomorTiket || cal.ticket?.nomorTiket || '').trim(),
    qaId: String(cal.qaId || ''),
    qaName: String(cal.qaName || ''),
    calibratorId: String(cal.calibratorId || ''),
    calibratorName: String(cal.calibratorName || ''),
    calibratorRole: String(cal.calibratorRole || 'admin'),
    tanggalKalibrasi: String(cal.tanggalKalibrasi || ''),
    nilaiSamplingQa: Number(cal.nilaiSamplingQA) || 0,
    nilaiKalibrasi: Number(cal.nilaiKalibrasi) || 0,
    persentaseKesesuaian: Number(cal.persentaseKesesuaian) || 0,
    selisihNilai: Number(cal.selisihNilai) || 0,
    payload: cal,
    updatedAt: new Date(),
  };
}

function mapRowToCalibration(r: typeof calibrations.$inferSelect): CalibrationRecord {
  if (r.payload && typeof r.payload === 'object') {
    const cal = r.payload as CalibrationRecord;
    return { ...cal, id: r.id };
  }
  return {
    id: r.id,
    samplingEvaluationId: r.samplingEvaluationId,
    nomorTiket: r.nomorTiket,
    ticket: {
      nomorTiket: r.nomorTiket,
      tanggalTiket: r.tanggalKalibrasi,
      kategori: 'Informasi',
      pokokMasalah: '',
      topikMasalah: '',
      isiKeluhan: '',
      isiJawaban: '',
      rating: null,
      namaPetugas: '',
    },
    qaId: r.qaId,
    qaName: r.qaName,
    nilaiSamplingQA: r.nilaiSamplingQa,
    scoresQA: [],
    calibratorId: r.calibratorId,
    calibratorName: r.calibratorName,
    calibratorRole: (r.calibratorRole === 'pusat' ? 'pusat' : 'admin') as 'admin' | 'pusat',
    tanggalKalibrasi: r.tanggalKalibrasi,
    scoresKalibrasi: [],
    nilaiKalibrasi: r.nilaiKalibrasi,
    persentaseKesesuaian: r.persentaseKesesuaian,
    selisihNilai: r.selisihNilai,
    catatanKalibrasi: '',
  };
}

type DbExecutor = Parameters<Parameters<typeof sqlDb.transaction>[0]>[0] | typeof sqlDb;

async function upsertUsersTx(tx: DbExecutor, userList: User[]) {
  const seen = new Set<string>();
  const rows = userList
    .filter((u) => {
      const id = String(u?.id || '').trim();
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .map((u, idx) => mapUserToRow(u, idx));

  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE);
    await tx
      .insert(users)
      .values(chunk)
      .onConflictDoUpdate({
        target: users.id,
        set: {
          username: sql`excluded.username`,
          name: sql`excluded.name`,
          role: sql`excluded.role`,
          email: sql`excluded.email`,
          avatar: sql`excluded.avatar`,
          division: sql`excluded.division`,
          nip: sql`excluded.nip`,
          password: sql`excluded.password`,
          team: sql`excluded.team`,
          sortOrder: sql`excluded.sort_order`,
          updatedAt: sql`now()`,
        },
      });
  }
}

async function replaceUsersTx(tx: DbExecutor, userList: User[]) {
  await tx.delete(users);
  if (userList.length > 0) {
    await upsertUsersTx(tx, userList);
  }
}

async function upsertIndicatorsTx(tx: DbExecutor, indList: Indicator[]) {
  const seen = new Set<string>();
  const rows = indList
    .filter((ind) => {
      const id = String(ind?.id || '').trim();
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .map((ind, idx) => mapIndicatorToRow(ind, idx));

  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE);
    await tx
      .insert(indicators)
      .values(chunk)
      .onConflictDoUpdate({
        target: indicators.id,
        set: {
          nomorSop: sql`excluded.nomor_sop`,
          nama: sql`excluded.nama`,
          deskripsi: sql`excluded.deskripsi`,
          bobot: sql`excluded.bobot`,
          skalaMin: sql`excluded.skala_min`,
          skalaMax: sql`excluded.skala_max`,
          kriteriaContoh: sql`excluded.kriteria_contoh`,
          pilihanNilai: sql`excluded.pilihan_nilai`,
          sortOrder: sql`excluded.sort_order`,
          updatedAt: sql`now()`,
        },
      });
  }
}

async function replaceIndicatorsTx(tx: DbExecutor, indList: Indicator[]) {
  await tx.delete(indicators);
  if (indList.length > 0) {
    await upsertIndicatorsTx(tx, indList);
  }
}

async function upsertTicketsTx(tx: DbExecutor, ticketList: Ticket[]) {
  const byKey = new Map<string, ReturnType<typeof mapTicketToRow>>();
  for (const t of ticketList) {
    const no = String(t?.nomorTiket ?? '').trim();
    if (!no) continue;
    const key = no.toLowerCase();
    const existing = byKey.get(key);
    const mapped = mapTicketToRow({ ...t, nomorTiket: no });
    if (!existing || (!existing.sampled && mapped.sampled)) {
      byKey.set(key, mapped);
    }
  }
  const rows = Array.from(byKey.values());
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE);
    await tx
      .insert(tickets)
      .values(chunk)
      .onConflictDoUpdate({
        target: tickets.nomorTiket,
        set: {
          tanggalTiket: sql`excluded.tanggal_tiket`,
          kategori: sql`excluded.kategori`,
          pokokMasalah: sql`excluded.pokok_masalah`,
          topikMasalah: sql`excluded.topik_masalah`,
          isiKeluhan: sql`excluded.isi_keluhan`,
          isiJawaban: sql`excluded.isi_jawaban`,
          rating: sql`excluded.rating`,
          namaPetugas: sql`excluded.nama_petugas`,
          interaksi: sql`excluded.interaksi`,
          sampled: sql`excluded.sampled`,
          samplingId: sql`excluded.sampling_id`,
          updatedAt: sql`now()`,
        },
      });
  }
}

async function replaceTicketsTx(tx: DbExecutor, ticketList: Ticket[]) {
  await tx.delete(tickets);
  if (ticketList.length > 0) {
    await upsertTicketsTx(tx, ticketList);
  }
}

async function upsertEvaluationsTx(tx: DbExecutor, evalList: SamplingEvaluation[]) {
  const byId = new Map<string, ReturnType<typeof mapEvaluationToRow>>();
  for (const ev of evalList) {
    const id = String(ev?.id || '').trim();
    if (!id) continue;
    byId.set(id, mapEvaluationToRow(ev));
  }
  const rows = Array.from(byId.values());
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE);
    await tx
      .insert(evaluations)
      .values(chunk)
      .onConflictDoUpdate({
        target: evaluations.id,
        set: {
          nomorTiket: sql`excluded.nomor_tiket`,
          qaId: sql`excluded.qa_id`,
          qaName: sql`excluded.qa_name`,
          tanggalSampling: sql`excluded.tanggal_sampling`,
          sampledAt: sql`excluded.sampled_at`,
          sampledAtMs: sql`excluded.sampled_at_ms`,
          nilaiAwal: sql`excluded.nilai_awal`,
          nilaiFinal: sql`excluded.nilai_final`,
          catatanAwalQa: sql`excluded.catatan_awal_qa`,
          status: sql`excluded.status`,
          isAiEvaluated: sql`excluded.is_ai_evaluated`,
          isCalibrated: sql`excluded.is_calibrated`,
          calibrationId: sql`excluded.calibration_id`,
          petugasTeam: sql`excluded.petugas_team`,
          rebuttalBaseDate: sql`excluded.rebuttal_base_date`,
          payload: sql`excluded.payload`,
          updatedAt: sql`now()`,
        },
      });
  }
}

async function replaceEvaluationsTx(tx: DbExecutor, evalList: SamplingEvaluation[]) {
  await tx.delete(evaluations);
  if (evalList.length > 0) {
    await upsertEvaluationsTx(tx, evalList);
  }
}

async function upsertCalibrationsTx(tx: DbExecutor, calList: CalibrationRecord[]) {
  const byId = new Map<string, ReturnType<typeof mapCalibrationToRow>>();
  for (const cal of calList) {
    const id = String(cal?.id || '').trim();
    if (!id) continue;
    byId.set(id, mapCalibrationToRow(cal));
  }
  const rows = Array.from(byId.values());
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE);
    await tx
      .insert(calibrations)
      .values(chunk)
      .onConflictDoUpdate({
        target: calibrations.id,
        set: {
          samplingEvaluationId: sql`excluded.sampling_evaluation_id`,
          nomorTiket: sql`excluded.nomor_tiket`,
          qaId: sql`excluded.qa_id`,
          qaName: sql`excluded.qa_name`,
          calibratorId: sql`excluded.calibrator_id`,
          calibratorName: sql`excluded.calibrator_name`,
          calibratorRole: sql`excluded.calibrator_role`,
          tanggalKalibrasi: sql`excluded.tanggal_kalibrasi`,
          nilaiSamplingQa: sql`excluded.nilai_sampling_qa`,
          nilaiKalibrasi: sql`excluded.nilai_kalibrasi`,
          persentaseKesesuaian: sql`excluded.persentase_kesesuaian`,
          selisihNilai: sql`excluded.selisih_nilai`,
          payload: sql`excluded.payload`,
          updatedAt: sql`now()`,
        },
      });
  }
}

async function replaceCalibrationsTx(tx: DbExecutor, calList: CalibrationRecord[]) {
  await tx.delete(calibrations);
  if (calList.length > 0) {
    await upsertCalibrationsTx(tx, calList);
  }
}

async function writeMetaTx(tx: DbExecutor, key: string, value: unknown, version = 1) {
  await tx
    .insert(appMeta)
    .values({
      key,
      value,
      version,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: appMeta.key,
      set: {
        value: sql`excluded.value`,
        version: sql`excluded.version`,
        updatedAt: sql`now()`,
      },
    });
}

async function bumpVersionTx(
  tx: DbExecutor,
  options?: { sheetConfig?: GoogleSheetConfig; deletedEvaluationIds?: string[] }
): Promise<{ version: number; lastUpdated: string }> {
  const existing = await tx
    .select()
    .from(appMeta)
    .where(eq(appMeta.key, META_SERVER_STATE))
    .limit(1);

  const prevVersion = existing[0]?.version ?? 0;
  const version = prevVersion + 1;
  const lastUpdated = formatJakartaTime(new Date());

  await writeMetaTx(
    tx,
    META_SERVER_STATE,
    { lastUpdated, storageEngine: 'cloud_sql' },
    version
  );

  if (options?.sheetConfig !== undefined) {
    await writeMetaTx(tx, META_SHEET_CONFIG, options.sheetConfig, version);
  }
  if (options?.deletedEvaluationIds !== undefined) {
    await writeMetaTx(
      tx,
      META_DELETED_EVAL_IDS,
      options.deletedEvaluationIds.slice(-300),
      version
    );
  }
  readEpoch += 1;
  inFlightDbLoad = null;
  return { version, lastUpdated };
}

function readLegacyJsonSeed(): Partial<ServerDatabase> | null {
  const candidates = [
    path.resolve(process.cwd(), 'data', 'senada_db.json'),
    '/tmp/senada_db_data/senada_db.json',
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return parsed as Partial<ServerDatabase>;
        }
      } catch (err) {
        console.error('[CloudSQL] Error reading legacy seed JSON:', err);
      }
    }
  }
  return null;
}

/**
 * Idempotent one-time bootstrap: migrates existing data/senada_db.json (or initial defaults)
 * into Cloud SQL PostgreSQL if app_meta('server_state') does not exist yet.
 */
export async function ensureCloudSqlInitialized(): Promise<void> {
  if (migrationVerified) return;
  if (migrationPromise) return migrationPromise;

  migrationPromise = (async () => {
    try {
      const existing = await sqlDb
        .select({ key: appMeta.key })
        .from(appMeta)
        .where(eq(appMeta.key, META_SERVER_STATE))
        .limit(1);

      if (existing.length > 0) {
        migrationVerified = true;
        return;
      }

      const seed = readLegacyJsonSeed();
      const seedUsers =
        Array.isArray(seed?.users) && seed.users.length > 0 ? seed.users : INITIAL_USERS;
      const seedIndicators =
        Array.isArray(seed?.indicators) && seed.indicators.length > 0
          ? seed.indicators
          : INITIAL_INDICATORS;
      const deletedIds = Array.isArray(seed?.deletedEvaluationIds)
        ? seed.deletedEvaluationIds.map((id) => String(id || '').trim()).filter(Boolean)
        : [];
      const deletedSet = new Set(deletedIds);

      const evalDedupe = deduplicateEvaluationsByTicketNumber(
        Array.isArray(seed?.evaluations) ? seed.evaluations : [],
        deletedSet
      );
      const ticketDedupe = deduplicateTicketsPrioritizingSampled(
        Array.isArray(seed?.tickets) ? seed.tickets : [],
        evalDedupe.evaluations,
        deletedSet
      );
      const reconciledTickets = ensureSampledTicketsFromEvaluations(
        ticketDedupe.tickets,
        evalDedupe.evaluations,
        deletedSet
      );
      const seedCalibrations = Array.isArray(seed?.calibrations) ? seed.calibrations : [];
      const seedVersion = typeof seed?.version === 'number' && seed.version > 0 ? seed.version : 1;
      const seedLastUpdated = seed?.lastUpdated || formatJakartaTime(new Date());
      const baseCfg = seed?.sheetConfig || defaultSheetConfig();
      const seedSheetConfig: GoogleSheetConfig = {
        ...baseCfg,
        url: baseCfg.url ?? null,
        totalSyncedRows: reconciledTickets.length,
        totalEvaluations: evalDedupe.evaluations.length,
        totalCalibrations: seedCalibrations.length,
      };

      await sqlDb.transaction(async (tx) => {
        const recheck = await tx
          .select({ key: appMeta.key })
          .from(appMeta)
          .where(eq(appMeta.key, META_SERVER_STATE))
          .limit(1);
        if (recheck.length > 0) return;

        await replaceUsersTx(tx, seedUsers);
        await replaceIndicatorsTx(tx, seedIndicators);
        await replaceTicketsTx(tx, reconciledTickets);
        await replaceEvaluationsTx(tx, evalDedupe.evaluations);
        await replaceCalibrationsTx(tx, seedCalibrations);

        await writeMetaTx(
          tx,
          META_SERVER_STATE,
          { lastUpdated: seedLastUpdated, storageEngine: 'cloud_sql' },
          seedVersion
        );
        await writeMetaTx(tx, META_SHEET_CONFIG, seedSheetConfig, seedVersion);
        await writeMetaTx(tx, META_DELETED_EVAL_IDS, deletedIds, seedVersion);

        if (reconciledTickets.length > 0) {
          await tx.insert(sheetSyncLogs).values({
            sourceName: 'Migrasi Data Awal ke Cloud SQL',
            sourceUrl: seedSheetConfig.url ?? null,
            syncMode: 'initial_migration',
            rowCount: reconciledTickets.length,
            addedCount: reconciledTickets.length,
            syncedBy: 'Sistem',
          });
        }
      });

      migrationVerified = true;
    } catch (err) {
      throw wrapDbError(
        'ensureCloudSqlInitialized',
        'Gagal menginisialisasi basis data Cloud SQL.',
        err
      );
    } finally {
      migrationPromise = null;
    }
  })();

  return migrationPromise;
}

export async function getDbVersionFromCloudSql(): Promise<{
  version: number;
  syncRevision: number;
  lastUpdated: string;
}> {
  await ensureCloudSqlInitialized();
  try {
    return await withTransientRetry(async () => {
      const metaRows = await sqlDb
        .select({
          key: appMeta.key,
          value: appMeta.value,
          version: appMeta.version,
        })
        .from(appMeta)
        .where(inArray(appMeta.key, [META_SERVER_STATE, META_SHEET_CONFIG]));

      const metaMap = new Map(metaRows.map((m) => [m.key, m]));
      const serverStateMeta = metaMap.get(META_SERVER_STATE);
      const sheetMeta = metaMap.get(META_SHEET_CONFIG);
      const serverStateVal = (serverStateMeta?.value || {}) as { lastUpdated?: string };
      const sheetVal = (sheetMeta?.value || {}) as { syncRevision?: number };
      return {
        version: serverStateMeta?.version ?? 1,
        syncRevision: Number(sheetVal.syncRevision || 0),
        lastUpdated: serverStateVal.lastUpdated || '',
      };
    });
  } catch (err) {
    throw wrapDbError(
      'getDbVersionFromCloudSql',
      'Gagal memeriksa versi data di server Cloud SQL.',
      err
    );
  }
}

async function runLoadDbFromCloudSql(): Promise<ServerDatabase> {
  await ensureCloudSqlInitialized();
  return withTransientRetry(async () => {
    const [metaRows, userRows, indicatorRows, ticketRows, evalRows, calRows] = await Promise.all([
      sqlDb.select().from(appMeta),
      sqlDb.select().from(users).orderBy(users.sortOrder, users.id),
      sqlDb.select().from(indicators).orderBy(indicators.sortOrder, indicators.id),
      sqlDb.select().from(tickets),
      sqlDb.select().from(evaluations).orderBy(desc(evaluations.sampledAtMs), desc(evaluations.updatedAt)),
      sqlDb.select().from(calibrations).orderBy(desc(calibrations.tanggalKalibrasi), desc(calibrations.updatedAt)),
    ]);

    const metaMap = new Map(metaRows.map((m) => [m.key, m]));
    const serverStateMeta = metaMap.get(META_SERVER_STATE);
    const sheetMeta = metaMap.get(META_SHEET_CONFIG);
    const deletedMeta = metaMap.get(META_DELETED_EVAL_IDS);

    const version = serverStateMeta?.version ?? 1;
    const serverStateVal = (serverStateMeta?.value || {}) as { lastUpdated?: string };
    const lastUpdated = serverStateVal.lastUpdated || formatJakartaTime(new Date());

    const deletedIds = Array.isArray(deletedMeta?.value)
      ? (deletedMeta.value as string[]).map((id) => String(id || '').trim()).filter(Boolean)
      : [];
    const deletedSet = new Set(deletedIds);

    const loadedUsers = userRows.length > 0 ? userRows.map(mapRowToUser) : [...INITIAL_USERS];
    const loadedIndicators =
      indicatorRows.length > 0 ? indicatorRows.map(mapRowToIndicator) : [...INITIAL_INDICATORS];
    const loadedEvals = evalRows.map(mapRowToEvaluation);
    const loadedTickets = ensureSampledTicketsFromEvaluations(
      ticketRows.map(mapRowToTicket),
      loadedEvals,
      deletedSet
    );
    const loadedCals = calRows.map(mapRowToCalibration);

    const rawCfg =
      sheetMeta?.value && typeof sheetMeta.value === 'object'
        ? (sheetMeta.value as GoogleSheetConfig)
        : defaultSheetConfig();

    return {
      version,
      lastUpdated,
      users: loadedUsers,
      indicators: loadedIndicators,
      tickets: loadedTickets,
      evaluations: loadedEvals,
      calibrations: loadedCals,
      sheetConfig: {
        ...rawCfg,
        url: rawCfg.url ?? null,
        totalSyncedRows: loadedTickets.length,
        totalEvaluations: loadedEvals.length,
        totalCalibrations: loadedCals.length,
      },
      deletedEvaluationIds: deletedIds,
      storageEngine: 'cloud_sql',
    };
  });
}

export async function loadDbFromCloudSql(): Promise<ServerDatabase> {
  const currentEpoch = readEpoch;
  if (inFlightDbLoad && inFlightDbLoad.epoch === currentEpoch) {
    return inFlightDbLoad.promise;
  }

  const promise = runLoadDbFromCloudSql()
    .catch((err) => {
      throw wrapDbError(
        'loadDbFromCloudSql',
        'Gagal memuat data dari server Cloud SQL.',
        err
      );
    })
    .finally(() => {
      if (inFlightDbLoad && inFlightDbLoad.promise === promise) {
        inFlightDbLoad = null;
      }
    });

  inFlightDbLoad = { epoch: currentEpoch, promise };
  return promise;
}

export async function syncTicketsInCloudSql(
  incomingTickets: Ticket[],
  mode: 'use_data' | 'append_data' = 'use_data',
  sheetUrl?: string,
  meta?: { sourceName?: string; syncedBy?: string; includeDb?: boolean }
): Promise<{
  tickets?: Ticket[];
  addedCount: number;
  totalCount: number;
  message: string;
  version: number;
  lastUpdated: string;
  sheetConfig: GoogleSheetConfig;
  db?: ServerDatabase;
}> {
  await ensureCloudSqlInitialized();
  try {
    const [existingTicketRows, evalMetaRows, calCountRows, sheetMetaRows] = await Promise.all([
      sqlDb.select().from(tickets),
      sqlDb
        .select({ id: evaluations.id, nomorTiket: evaluations.nomorTiket })
        .from(evaluations),
      sqlDb.select({ count: sql<number>`count(*)::int` }).from(calibrations),
      sqlDb.select().from(appMeta).where(eq(appMeta.key, META_SHEET_CONFIG)).limit(1),
    ]);

    const currentSheetCfg =
      sheetMetaRows[0]?.value && typeof sheetMetaRows[0].value === 'object'
        ? (sheetMetaRows[0].value as GoogleSheetConfig)
        : defaultSheetConfig();
    const totalCalibrations = Number(calCountRows[0]?.count ?? 0);

    const sampledSet = new Set<string>();
    const evalMap = new Map<string, string>();
    for (const e of evalMetaRows) {
      const num = normTicketKey(e.nomorTiket);
      if (num) {
        sampledSet.add(num);
        evalMap.set(num, e.id);
      }
    }

    const existingSampledTickets: Ticket[] = [];
    const existingTicketMap = new Map<string, Ticket>();
    const dedupedExisting: Ticket[] = [];
    const dedupedIndexByKey = new Map<string, number>();

    for (const r of existingTicketRows) {
      const t = mapRowToTicket(r);
      const key = normTicketKey(t.nomorTiket);
      if (!key) continue;
      const isSampled = Boolean(t.sampled) || sampledSet.has(key);
      const normalizedTicket: Ticket = {
        ...t,
        nomorTiket: sanitizePgText(t.nomorTiket).trim(),
        rating: sanitizeRating(t.rating),
        sampled: isSampled,
        samplingId: t.samplingId || (isSampled ? evalMap.get(key) : undefined),
      };
      const prev = existingTicketMap.get(key);
      if (!prev) {
        existingTicketMap.set(key, normalizedTicket);
        dedupedIndexByKey.set(key, dedupedExisting.length);
        dedupedExisting.push(normalizedTicket);
      } else if (!prev.sampled && normalizedTicket.sampled) {
        existingTicketMap.set(key, normalizedTicket);
        const idx = dedupedIndexByKey.get(key);
        if (idx !== undefined) dedupedExisting[idx] = normalizedTicket;
      }
    }

    for (const t of dedupedExisting) {
      if (t.sampled) existingSampledTickets.push(t);
    }

    let finalTickets: Ticket[] = [];
    let addedCount = 0;

    if (mode === 'append_data') {
      finalTickets = [...dedupedExisting];
      const finalIndexByKey = new Map<string, number>(dedupedIndexByKey);
      for (const inc of incomingTickets) {
        const cleanNo = sanitizePgText(inc?.nomorTiket).trim();
        const key = cleanNo.toLowerCase();
        if (!key) continue;
        if (!existingTicketMap.has(key)) {
          const isSampled = sampledSet.has(key);
          const ticketToAdd: Ticket = {
            ...inc,
            nomorTiket: cleanNo,
            rating: sanitizeRating(inc.rating),
            sampled: isSampled,
            samplingId: isSampled ? evalMap.get(key) : undefined,
          };
          finalIndexByKey.set(key, finalTickets.length);
          finalTickets.push(ticketToAdd);
          existingTicketMap.set(key, ticketToAdd);
          addedCount++;
        } else {
          const idx = finalIndexByKey.get(key);
          if (idx !== undefined) {
            const existing = finalTickets[idx];
            const isSampled = Boolean(existing.sampled) || sampledSet.has(key);
            finalTickets[idx] = {
              ...existing,
              ...(existing.interaksi === undefined && inc.interaksi
                ? { interaksi: sanitizePgText(inc.interaksi) }
                : {}),
              sampled: isSampled,
              samplingId: existing.samplingId || (isSampled ? evalMap.get(key) : undefined),
            };
          }
        }
      }
    } else {
      const sampledMap = new Map<string, Ticket>();
      existingSampledTickets.forEach((t) => sampledMap.set(normTicketKey(t.nomorTiket), t));

      const incomingMap = new Map<string, Ticket>();
      for (const inc of incomingTickets) {
        const cleanNo = sanitizePgText(inc?.nomorTiket).trim();
        const key = cleanNo.toLowerCase();
        if (!key || incomingMap.has(key)) continue;
        const existingSampled = sampledMap.get(key);
        const isSampled = sampledSet.has(key) || Boolean(existingSampled);
        const processed: Ticket = existingSampled
          ? {
              ...existingSampled,
              ...(existingSampled.interaksi === undefined && inc.interaksi
                ? { interaksi: sanitizePgText(inc.interaksi) }
                : {}),
              sampled: true,
              samplingId: existingSampled.samplingId || evalMap.get(key),
            }
          : {
              ...inc,
              nomorTiket: cleanNo,
              rating: sanitizeRating(inc.rating),
              sampled: isSampled,
              samplingId: isSampled ? evalMap.get(key) : undefined,
            };
        incomingMap.set(key, processed);
      }

      finalTickets = Array.from(incomingMap.values());
      for (const sTicket of existingSampledTickets) {
        const key = normTicketKey(sTicket.nomorTiket);
        if (!incomingMap.has(key)) {
          finalTickets.unshift(sTicket);
        }
      }
      addedCount = finalTickets.length;
    }

    const dates = finalTickets.map((t) => t.tanggalTiket).filter(Boolean).sort();
    const minDate = dates[0] || '';
    const maxDate = dates[dates.length - 1] || '';
    const dateRange =
      minDate && maxDate ? (minDate === maxDate ? minDate : `${minDate} s.d. ${maxDate}`) : undefined;

    const nextSheetConfig: GoogleSheetConfig = {
      ...currentSheetCfg,
      url: sheetUrl || currentSheetCfg.url || null,
      totalSyncedRows: finalTickets.length,
      totalEvaluations: evalMetaRows.length,
      totalCalibrations,
      ...(dateRange ? { dateRange } : {}),
      lastSyncedAt: formatJakartaTime(new Date()),
      status: 'success',
      syncMode: mode,
      syncRevision: Date.now(),
      ...(meta?.syncedBy ? { syncedBy: meta.syncedBy } : {}),
    };

    const metaResult = await sqlDb.transaction(async (tx) => {
      if (mode === 'use_data') {
        await replaceTicketsTx(tx, finalTickets);
      } else {
        await upsertTicketsTx(tx, finalTickets);
      }
      const bumped = await bumpVersionTx(tx, { sheetConfig: nextSheetConfig });
      await tx.insert(sheetSyncLogs).values({
        sourceName: sanitizePgText(
          meta?.sourceName || (sheetUrl ? 'Google Sheet' : 'Sinkron Data Tiket')
        ),
        sourceUrl: sheetUrl ? sanitizePgText(sheetUrl) : nextSheetConfig.url || null,
        syncMode: mode,
        rowCount: incomingTickets.length,
        addedCount,
        syncedBy: meta?.syncedBy ? sanitizePgText(meta.syncedBy) : null,
      });
      return bumped;
    });

    const message =
      mode === 'append_data'
        ? `Berhasil menambah ${addedCount} data baru ke Cloud SQL tanpa duplikasi. Total tiket tersimpan: ${finalTickets.length}.`
        : `Berhasil menyimpan ${finalTickets.length} data ke Cloud SQL (data sampled & kalibrasi tetap terjaga).`;

    if (meta?.includeDb === false) {
      return {
        addedCount,
        totalCount: finalTickets.length,
        message,
        version: metaResult.version,
        lastUpdated: metaResult.lastUpdated,
        sheetConfig: nextSheetConfig,
      };
    }

    const updatedDb = await loadDbFromCloudSql();
    return {
      tickets: updatedDb.tickets,
      addedCount,
      totalCount: updatedDb.tickets.length,
      message,
      version: updatedDb.version,
      lastUpdated: updatedDb.lastUpdated,
      sheetConfig: updatedDb.sheetConfig,
      db: updatedDb,
    };
  } catch (err) {
    throw wrapDbError(
      'syncTicketsInCloudSql',
      'Gagal menyinkronkan data tiket ke Cloud SQL.',
      err
    );
  }
}

export async function clearSyncedTicketsInCloudSql(
  _scope: 'unsampled_only' | 'all_synced' = 'unsampled_only',
  syncedBy?: string
): Promise<{ deletedCount: number; remainingCount: number; db: ServerDatabase; message: string }> {
  await ensureCloudSqlInitialized();
  try {
    const current = await loadDbFromCloudSql();
    const previousCount = current.tickets.length;

    const evalByNo = new Map<string, SamplingEvaluation>();
    for (const e of current.evaluations) {
      const k = normTicketKey(e.nomorTiket || e.ticket?.nomorTiket);
      if (k && !evalByNo.has(k)) evalByNo.set(k, e);
    }

    const keptUnsorted = current.tickets
      .filter((t) => {
        const k = normTicketKey(t.nomorTiket);
        return Boolean(t.sampled) || (k !== '' && evalByNo.has(k));
      })
      .map((t) => {
        const k = normTicketKey(t.nomorTiket);
        const matchedEval = k ? evalByNo.get(k) : undefined;
        return matchedEval ? { ...t, sampled: true, samplingId: t.samplingId || matchedEval.id } : t;
      });

    const deletedSet = new Set(current.deletedEvaluationIds || []);
    const remaining = ensureSampledTicketsFromEvaluations(
      keptUnsorted,
      current.evaluations,
      deletedSet
    );
    const deletedCount = Math.max(0, previousCount - remaining.length);

    const dates = remaining.map((t) => t.tanggalTiket).filter(Boolean).sort();
    const minDate = dates[0] || '';
    const maxDate = dates[dates.length - 1] || '';
    const dateRange =
      minDate && maxDate ? (minDate === maxDate ? minDate : `${minDate} s.d. ${maxDate}`) : undefined;

    const nextSheetConfig: GoogleSheetConfig = {
      url: null,
      autoSync: false,
      totalSyncedRows: remaining.length,
      totalEvaluations: current.evaluations.length,
      totalCalibrations: current.calibrations.length,
      ...(dateRange ? { dateRange } : {}),
      status: 'cleared',
      syncRevision: Date.now(),
    };

    await sqlDb.transaction(async (tx) => {
      await replaceTicketsTx(tx, remaining);
      await bumpVersionTx(tx, { sheetConfig: nextSheetConfig });
      await tx.insert(sheetSyncLogs).values({
        sourceName: 'Hapus Data Sinkron Belum Sampling',
        sourceUrl: null,
        syncMode: 'clear_unsampled',
        rowCount: deletedCount,
        addedCount: 0,
        syncedBy: syncedBy || null,
      });
    });

    const updatedDb = await loadDbFromCloudSql();
    return {
      deletedCount,
      remainingCount: remaining.length,
      db: updatedDb,
      message:
        remaining.length === 0
          ? `Berhasil menghapus ${deletedCount} data tiket sinkronisasi dan mereset tautan spreadsheet dari Cloud SQL.`
          : `Tautan spreadsheet & ${deletedCount} tiket belum disampling berhasil dihapus (${remaining.length} data yang sudah disampling tetap dipertahankan).`,
    };
  } catch (err) {
    throw wrapDbError(
      'clearSyncedTicketsInCloudSql',
      'Gagal menghapus data sinkronisasi di Cloud SQL.',
      err
    );
  }
}

export async function saveEvaluationInCloudSql(
  evaluation: SamplingEvaluation
): Promise<ServerDatabase> {
  await ensureCloudSqlInitialized();
  try {
    await sqlDb.transaction(async (tx) => {
      await upsertEvaluationsTx(tx, [evaluation]);
      const ticketNo = String(evaluation.nomorTiket || evaluation.ticket?.nomorTiket || '').trim();
      if (ticketNo) {
        const existingTicket = await tx
          .select()
          .from(tickets)
          .where(eq(tickets.nomorTiket, ticketNo))
          .limit(1);

        if (existingTicket.length > 0) {
          await tx
            .update(tickets)
            .set({ sampled: true, samplingId: evaluation.id, updatedAt: new Date() })
            .where(eq(tickets.nomorTiket, ticketNo));
        } else if (evaluation.ticket) {
          await upsertTicketsTx(tx, [
            { ...evaluation.ticket, nomorTiket: ticketNo, sampled: true, samplingId: evaluation.id },
          ]);
        }
      }
      await bumpVersionTx(tx);
    });
    return await loadDbFromCloudSql();
  } catch (err) {
    throw wrapDbError(
      'saveEvaluationInCloudSql',
      'Gagal menyimpan hasil evaluasi ke Cloud SQL.',
      err
    );
  }
}

export async function saveCalibrationInCloudSql(
  calibration: CalibrationRecord
): Promise<ServerDatabase> {
  await ensureCloudSqlInitialized();
  try {
    await sqlDb.transaction(async (tx) => {
      await upsertCalibrationsTx(tx, [calibration]);
      const evalRow = await tx
        .select()
        .from(evaluations)
        .where(eq(evaluations.id, calibration.samplingEvaluationId))
        .limit(1);

      if (evalRow[0]) {
        const currentEval = mapRowToEvaluation(evalRow[0]);
        const updatedEval: SamplingEvaluation = {
          ...currentEval,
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
        await upsertEvaluationsTx(tx, [updatedEval]);
      }
      await bumpVersionTx(tx);
    });
    return await loadDbFromCloudSql();
  } catch (err) {
    throw wrapDbError(
      'saveCalibrationInCloudSql',
      'Gagal menyimpan hasil kalibrasi ke Cloud SQL.',
      err
    );
  }
}

export async function updateEvaluationInCloudSql(
  evaluationId: string,
  updates: Partial<SamplingEvaluation>
): Promise<ServerDatabase> {
  await ensureCloudSqlInitialized();
  try {
    await sqlDb.transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(evaluations)
        .where(eq(evaluations.id, evaluationId))
        .limit(1);
      if (existing[0]) {
        const merged: SamplingEvaluation = {
          ...mapRowToEvaluation(existing[0]),
          ...updates,
          id: evaluationId,
        };
        await upsertEvaluationsTx(tx, [merged]);
        if (updates.ticket && merged.nomorTiket) {
          await upsertTicketsTx(tx, [
            { ...updates.ticket, nomorTiket: merged.nomorTiket, sampled: true, samplingId: evaluationId },
          ]);
        }
        await bumpVersionTx(tx);
      }
    });
    return await loadDbFromCloudSql();
  } catch (err) {
    throw wrapDbError(
      'updateEvaluationInCloudSql',
      'Gagal memperbarui data evaluasi di Cloud SQL.',
      err
    );
  }
}

export async function deleteEvaluationsByPeriodInCloudSql(period: string): Promise<{
  count: number;
  db: ServerDatabase;
  message: string;
}> {
  await ensureCloudSqlInitialized();
  try {
    const current = await loadDbFromCloudSql();
    const toDelete =
      period === 'all'
        ? [...current.evaluations]
        : current.evaluations.filter((e) => e.tanggalSampling && e.tanggalSampling.startsWith(period));

    if (toDelete.length === 0) {
      return { count: 0, db: current, message: 'Tidak ada data evaluasi pada periode tersebut.' };
    }

    const deleteIds = toDelete.map((e) => e.id);
    const deleteTicketNumbers = Array.from(
      new Set(toDelete.map((e) => String(e.nomorTiket).trim()).filter(Boolean))
    );
    const mergedDeleted = Array.from(
      new Set([...(current.deletedEvaluationIds || []), ...deleteIds])
    ).slice(-300);

    await sqlDb.transaction(async (tx) => {
      for (let i = 0; i < deleteIds.length; i += BATCH_SIZE) {
        const idChunk = deleteIds.slice(i, i + BATCH_SIZE);
        await tx.delete(evaluations).where(inArray(evaluations.id, idChunk));
        await tx.delete(calibrations).where(inArray(calibrations.samplingEvaluationId, idChunk));
      }
      for (let i = 0; i < deleteTicketNumbers.length; i += BATCH_SIZE) {
        const tChunk = deleteTicketNumbers.slice(i, i + BATCH_SIZE);
        await tx
          .update(tickets)
          .set({ sampled: false, samplingId: null, updatedAt: new Date() })
          .where(inArray(tickets.nomorTiket, tChunk));
      }
      await bumpVersionTx(tx, { deletedEvaluationIds: mergedDeleted });
    });

    const updatedDb = await loadDbFromCloudSql();
    return {
      count: toDelete.length,
      db: updatedDb,
      message: `Berhasil menghapus ${toDelete.length} data evaluasi untuk periode ${period === 'all' ? 'Semua' : period}.`,
    };
  } catch (err) {
    throw wrapDbError(
      'deleteEvaluationsByPeriodInCloudSql',
      'Gagal menghapus evaluasi berdasarkan periode di Cloud SQL.',
      err
    );
  }
}

export async function resetEvaluationInCloudSql(evaluationId: string): Promise<{
  success: boolean;
  db: ServerDatabase;
  message: string;
}> {
  await ensureCloudSqlInitialized();
  try {
    const current = await loadDbFromCloudSql();
    const target = current.evaluations.find((e) => e.id === evaluationId);

    if (!target) {
      return {
        success: false,
        db: current,
        message: 'Data hasil sampling tidak ditemukan atau sudah direset sebelumnya.',
      };
    }

    const normalizedNo = normTicketKey(target.nomorTiket);
    const isCalibrated =
      Boolean(target.isCalibrated) ||
      Boolean(target.calibrationId) ||
      Boolean(target.calibratedBy) ||
      current.calibrations.some(
        (c) =>
          c.samplingEvaluationId === target.id ||
          (normalizedNo !== '' && normTicketKey(c.nomorTiket) === normalizedNo)
      );

    if (isCalibrated) {
      return {
        success: false,
        db: current,
        message: `Tiket ${target.nomorTiket} sudah dikalibrasi sehingga tidak dapat direset.`,
      };
    }

    const deadlineRef = target.rebuttalBaseDate || target.tanggalSampling;
    const deadlinePassed = isRebuttalDeadlinePassedJakarta(deadlineRef);
    const isFinished =
      target.status === 'KEPUTUSAN_AKHIR' ||
      Boolean(target.keputusanAkhir) ||
      target.status === 'SELESAI_DITERIMA' ||
      deadlinePassed;

    if (isFinished) {
      return {
        success: false,
        db: current,
        message: `Tiket ${target.nomorTiket} sudah selesai masa sanggah atau sudah memiliki nilai akhir sehingga tidak dapat direset.`,
      };
    }

    const mergedDeleted = Array.from(
      new Set([...(current.deletedEvaluationIds || []), target.id])
    ).slice(-300);

    await sqlDb.transaction(async (tx) => {
      await tx.delete(evaluations).where(eq(evaluations.id, target.id));
      const matched = current.tickets.find(
        (t) => t.samplingId === target.id || (normalizedNo !== '' && normTicketKey(t.nomorTiket) === normalizedNo)
      );
      if (matched) {
        await tx
          .update(tickets)
          .set({ sampled: false, samplingId: null, updatedAt: new Date() })
          .where(eq(tickets.nomorTiket, matched.nomorTiket));
      } else if (target.ticket) {
        const { samplingId: _removed, ...restTicket } = target.ticket;
        await upsertTicketsTx(tx, [{ ...restTicket, sampled: false }]);
      }
      await bumpVersionTx(tx, {
        deletedEvaluationIds: mergedDeleted,
        sheetConfig: {
          ...current.sheetConfig,
          totalEvaluations: Math.max(0, current.evaluations.length - 1),
          syncRevision: Date.now(),
        },
      });
    });

    const updatedDb = await loadDbFromCloudSql();
    return {
      success: true,
      db: updatedDb,
      message: `Hasil sampling tiket ${target.nomorTiket} berhasil direset dan tiket kembali berstatus belum sampling untuk semua user.`,
    };
  } catch (err) {
    throw wrapDbError(
      'resetEvaluationInCloudSql',
      'Gagal mereset hasil sampling di Cloud SQL.',
      err
    );
  }
}

export async function updateIndicatorsInCloudSql(
  indicatorList: Indicator[]
): Promise<ServerDatabase> {
  await ensureCloudSqlInitialized();
  try {
    if (Array.isArray(indicatorList) && indicatorList.length > 0) {
      await sqlDb.transaction(async (tx) => {
        await replaceIndicatorsTx(tx, indicatorList);
        await bumpVersionTx(tx);
      });
    }
    return await loadDbFromCloudSql();
  } catch (err) {
    throw wrapDbError(
      'updateIndicatorsInCloudSql',
      'Gagal memperbarui indikator di Cloud SQL.',
      err
    );
  }
}

export async function resetIndicatorsInCloudSql(): Promise<ServerDatabase> {
  return await updateIndicatorsInCloudSql([...INITIAL_INDICATORS]);
}

export async function updateUsersInCloudSql(userList: User[]): Promise<ServerDatabase> {
  await ensureCloudSqlInitialized();
  try {
    await sqlDb.transaction(async (tx) => {
      await replaceUsersTx(tx, userList);
      await bumpVersionTx(tx);
    });
    return await loadDbFromCloudSql();
  } catch (err) {
    throw wrapDbError(
      'updateUsersInCloudSql',
      'Gagal memperbarui daftar pengguna di Cloud SQL.',
      err
    );
  }
}

export async function fixMissingUsersInCloudSql(): Promise<{
  added: boolean;
  db: ServerDatabase;
}> {
  await ensureCloudSqlInitialized();
  try {
    const current = await loadDbFromCloudSql();
    const existingUsernames = new Set(current.users.map((u) => u.username.toLowerCase()));
    const missing = INITIAL_USERS.filter((u) => !existingUsernames.has(u.username.toLowerCase()));
    if (missing.length === 0) {
      return { added: false, db: current };
    }
    const nextUsers = [...current.users, ...missing];
    const updatedDb = await updateUsersInCloudSql(nextUsers);
    return { added: true, db: updatedDb };
  } catch (err) {
    throw wrapDbError(
      'fixMissingUsersInCloudSql',
      'Gagal menyinkronkan pengguna bawaan di Cloud SQL.',
      err
    );
  }
}

export async function mergeLocalStateInCloudSql(payload: {
  evaluations?: SamplingEvaluation[];
  calibrations?: CalibrationRecord[];
  deletedEvaluationIds?: string[];
}): Promise<{ db: ServerDatabase; mergedEvaluations: number; mergedCalibrations: number }> {
  await ensureCloudSqlInitialized();
  try {
    const current = await loadDbFromCloudSql();
    const deletedSet = new Set([
      ...(current.deletedEvaluationIds || []),
      ...(Array.isArray(payload?.deletedEvaluationIds)
        ? payload.deletedEvaluationIds.map((id) => String(id || '').trim()).filter(Boolean)
        : []),
    ]);

    const statusRank: Record<string, number> = {
      MENUNGGU_REVIEW_PETUGAS: 1,
      PROSES_SANGGAHAN: 2,
      SELESAI_DITERIMA: 3,
      KEPUTUSAN_AKHIR: 4,
    };

    const pickBetterEval = (a: SamplingEvaluation, b: SamplingEvaluation): SamplingEvaluation => {
      const scoreA =
        (statusRank[a.status] || 0) * 100 + (a.isCalibrated ? 50 : 0) + (a.history?.length || 0);
      const scoreB =
        (statusRank[b.status] || 0) * 100 + (b.isCalibrated ? 50 : 0) + (b.history?.length || 0);
      return scoreB >= scoreA ? b : a;
    };

    const evalById = new Map<string, SamplingEvaluation>();
    for (const ev of current.evaluations) {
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

    const evalByNo = new Map<string, SamplingEvaluation>();
    for (const ev of evalById.values()) {
      const k = normTicketKey(ev.nomorTiket || ev.ticket?.nomorTiket);
      if (!k) {
        evalByNo.set(`__id_${ev.id}`, ev);
        continue;
      }
      const prev = evalByNo.get(k);
      evalByNo.set(k, prev ? pickBetterEval(prev, ev) : ev);
    }
    const nextEvaluations = Array.from(evalByNo.values());

    const calById = new Map<string, CalibrationRecord>();
    for (const cal of current.calibrations) {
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
    const nextCalibrations = Array.from(calById.values());

    const ticketDedupe = deduplicateTicketsPrioritizingSampled(
      current.tickets,
      nextEvaluations,
      deletedSet
    );
    const nextTickets = ensureSampledTicketsFromEvaluations(
      ticketDedupe.tickets,
      nextEvaluations,
      deletedSet
    );

    await sqlDb.transaction(async (tx) => {
      await replaceEvaluationsTx(tx, nextEvaluations);
      await replaceCalibrationsTx(tx, nextCalibrations);
      await replaceTicketsTx(tx, nextTickets);
      await bumpVersionTx(tx, {
        deletedEvaluationIds: Array.from(deletedSet).slice(-300),
        sheetConfig: {
          ...current.sheetConfig,
          totalSyncedRows: nextTickets.length,
          totalEvaluations: nextEvaluations.length,
          totalCalibrations: nextCalibrations.length,
          syncRevision: Date.now(),
        },
      });
    });

    const updatedDb = await loadDbFromCloudSql();
    return { db: updatedDb, mergedEvaluations, mergedCalibrations };
  } catch (err) {
    throw wrapDbError(
      'mergeLocalStateInCloudSql',
      'Gagal menggabungkan data lokal ke Cloud SQL.',
      err
    );
  }
}

export async function syncFullStateInCloudSql(
  state: Partial<ServerDatabase>,
  options?: { replaceTickets?: boolean }
): Promise<ServerDatabase> {
  await ensureCloudSqlInitialized();
  try {
    const current = await loadDbFromCloudSql();
    const sanitizedState = Object.fromEntries(
      Object.entries(state).filter(([, v]) => v !== undefined)
    ) as Partial<ServerDatabase>;

    const isClearingAll =
      sanitizedState.sheetConfig?.status === 'cleared' &&
      Array.isArray(sanitizedState.tickets) &&
      sanitizedState.tickets.length === 0 &&
      Array.isArray(sanitizedState.evaluations) &&
      sanitizedState.evaluations.length === 0;

    const isExplicitTicketReplace =
      Boolean(options?.replaceTickets) ||
      isClearingAll ||
      sanitizedState.sheetConfig?.syncMode === 'use_data';

    const deletedSet = new Set<string>(
      sanitizedState.deletedEvaluationIds || current.deletedEvaluationIds || []
    );

    const combinedEvals = isClearingAll
      ? []
      : Array.isArray(sanitizedState.evaluations)
        ? [...current.evaluations, ...sanitizedState.evaluations]
        : current.evaluations;
    const evalDedupe = deduplicateEvaluationsByTicketNumber(combinedEvals, deletedSet);

    const preservedSampled = !isClearingAll
      ? current.tickets.filter((t) => Boolean(t.sampled))
      : [];
    const combinedTickets = isClearingAll
      ? []
      : isExplicitTicketReplace
        ? [...(sanitizedState.tickets || []), ...preservedSampled]
        : Array.isArray(sanitizedState.tickets)
          ? [...current.tickets, ...sanitizedState.tickets]
          : current.tickets;

    const ticketDedupe = deduplicateTicketsPrioritizingSampled(
      combinedTickets,
      evalDedupe.evaluations,
      deletedSet
    );
    const nextTickets = isClearingAll
      ? []
      : ensureSampledTicketsFromEvaluations(
          ticketDedupe.tickets,
          evalDedupe.evaluations,
          deletedSet
        );

    const nextUsers =
      Array.isArray(sanitizedState.users) && sanitizedState.users.length > 0
        ? sanitizedState.users
        : current.users;
    const nextIndicators =
      Array.isArray(sanitizedState.indicators) && sanitizedState.indicators.length > 0
        ? sanitizedState.indicators
        : current.indicators;
    const nextCalibrations = isClearingAll
      ? []
      : Array.isArray(sanitizedState.calibrations)
        ? sanitizedState.calibrations
        : current.calibrations;

    const baseSheet = sanitizedState.sheetConfig || current.sheetConfig;
    const nextSheetConfig: GoogleSheetConfig = {
      ...baseSheet,
      url: baseSheet.url ?? null,
      totalSyncedRows: nextTickets.length,
      totalEvaluations: evalDedupe.evaluations.length,
      totalCalibrations: nextCalibrations.length,
      syncRevision: Number(baseSheet.syncRevision || 0) || Date.now(),
    };

    await sqlDb.transaction(async (tx) => {
      if (Array.isArray(sanitizedState.users) && sanitizedState.users.length > 0) {
        await replaceUsersTx(tx, nextUsers);
      }
      if (Array.isArray(sanitizedState.indicators) && sanitizedState.indicators.length > 0) {
        await replaceIndicatorsTx(tx, nextIndicators);
      }
      await replaceTicketsTx(tx, nextTickets);
      await replaceEvaluationsTx(tx, evalDedupe.evaluations);
      await replaceCalibrationsTx(tx, nextCalibrations);
      await bumpVersionTx(tx, {
        sheetConfig: nextSheetConfig,
        deletedEvaluationIds: Array.from(deletedSet).slice(-300),
      });
    });

    return await loadDbFromCloudSql();
  } catch (err) {
    throw wrapDbError(
      'syncFullStateInCloudSql',
      'Gagal menyinkronkan state aplikasi ke Cloud SQL.',
      err
    );
  }
}

export async function deduplicateTicketsInCloudSql(): Promise<{
  db: ServerDatabase;
  removedCount: number;
  keptSampledCount: number;
  totalCount: number;
}> {
  await ensureCloudSqlInitialized();
  try {
    const current = await loadDbFromCloudSql();
    const deletedSet = new Set(current.deletedEvaluationIds || []);
    const evalDedupe = deduplicateEvaluationsByTicketNumber(current.evaluations, deletedSet);
    const ticketDedupe = deduplicateTicketsPrioritizingSampled(
      current.tickets,
      evalDedupe.evaluations,
      deletedSet
    );

    if (evalDedupe.removedCount > 0 || ticketDedupe.changed || ticketDedupe.removedCount > 0) {
      await sqlDb.transaction(async (tx) => {
        await replaceEvaluationsTx(tx, evalDedupe.evaluations);
        await replaceTicketsTx(tx, ticketDedupe.tickets);
        await bumpVersionTx(tx, {
          sheetConfig: {
            ...current.sheetConfig,
            totalSyncedRows: ticketDedupe.tickets.length,
            totalEvaluations: evalDedupe.evaluations.length,
            totalCalibrations: current.calibrations.length,
            syncRevision: Date.now(),
          },
        });
      });
    }

    const updatedDb = await loadDbFromCloudSql();
    return {
      db: updatedDb,
      removedCount: ticketDedupe.removedCount,
      keptSampledCount: ticketDedupe.keptSampledCount,
      totalCount: updatedDb.tickets.length,
    };
  } catch (err) {
    throw wrapDbError(
      'deduplicateTicketsInCloudSql',
      'Gagal memeriksa duplikat tiket di Cloud SQL.',
      err
    );
  }
}

export async function clearAllDataInCloudSql(): Promise<ServerDatabase> {
  await ensureCloudSqlInitialized();
  try {
    await sqlDb.transaction(async (tx) => {
      await tx.delete(tickets);
      await tx.delete(evaluations);
      await tx.delete(calibrations);
      await bumpVersionTx(tx, {
        sheetConfig: defaultSheetConfig(),
        deletedEvaluationIds: [],
      });
    });
    return await loadDbFromCloudSql();
  } catch (err) {
    throw wrapDbError(
      'clearAllDataInCloudSql',
      'Gagal mereset seluruh data di Cloud SQL.',
      err
    );
  }
}

export async function getSheetSyncLogsFromCloudSql(
  limitCount = 50
): Promise<SheetSyncLogEntry[]> {
  await ensureCloudSqlInitialized();
  try {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limitCount)));
    const rows = await sqlDb
      .select()
      .from(sheetSyncLogs)
      .orderBy(desc(sheetSyncLogs.createdAt), desc(sheetSyncLogs.id))
      .limit(safeLimit);

    return rows.map((r) => ({
      id: r.id,
      sourceName: r.sourceName,
      sourceUrl: r.sourceUrl ?? null,
      syncMode: r.syncMode,
      rowCount: r.rowCount,
      addedCount: r.addedCount,
      syncedBy: r.syncedBy ?? null,
      createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
    }));
  } catch (err) {
    throw wrapDbError(
      'getSheetSyncLogsFromCloudSql',
      'Gagal memuat riwayat sinkronisasi Google Sheet dari Cloud SQL.',
      err
    );
  }
}

export async function deleteSheetSyncLogFromCloudSql(id: number): Promise<boolean> {
  await ensureCloudSqlInitialized();
  try {
    const safeId = Math.floor(id);
    if (!Number.isFinite(safeId) || safeId <= 0) {
      return false;
    }
    const deleted = await sqlDb
      .delete(sheetSyncLogs)
      .where(eq(sheetSyncLogs.id, safeId))
      .returning({ id: sheetSyncLogs.id });
    return deleted.length > 0;
  } catch (err) {
    throw wrapDbError(
      'deleteSheetSyncLogFromCloudSql',
      'Gagal menghapus catatan riwayat sinkronisasi dari Cloud SQL.',
      err
    );
  }
}
