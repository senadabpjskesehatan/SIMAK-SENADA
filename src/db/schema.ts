import {
  bigint,
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const appMeta = pgTable('app_meta', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  version: integer('version').notNull().default(1),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  uid: text('uid').unique(),
  username: text('username').notNull(),
  name: text('name').notNull(),
  role: text('role').notNull(),
  email: text('email').notNull(),
  avatar: text('avatar'),
  division: text('division'),
  nip: text('nip'),
  password: text('password'),
  team: text('team'),
  sortOrder: integer('sort_order').notNull().default(0),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const indicators = pgTable('indicators', {
  id: text('id').primaryKey(),
  nomorSop: integer('nomor_sop'),
  nama: text('nama').notNull(),
  deskripsi: text('deskripsi').notNull(),
  bobot: integer('bobot').notNull(),
  skalaMin: integer('skala_min'),
  skalaMax: integer('skala_max'),
  kriteriaContoh: jsonb('kriteria_contoh'),
  pilihanNilai: jsonb('pilihan_nilai'),
  sortOrder: integer('sort_order').notNull().default(0),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const tickets = pgTable('tickets', {
  nomorTiket: text('nomor_tiket').primaryKey(),
  tanggalTiket: text('tanggal_tiket').notNull(),
  kategori: text('kategori').notNull(),
  pokokMasalah: text('pokok_masalah').notNull(),
  topikMasalah: text('topik_masalah').notNull(),
  isiKeluhan: text('isi_keluhan').notNull(),
  isiJawaban: text('isi_jawaban').notNull(),
  rating: doublePrecision('rating'),
  namaPetugas: text('nama_petugas').notNull(),
  interaksi: text('interaksi'),
  sampled: boolean('sampled').notNull().default(false),
  samplingId: text('sampling_id'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const evaluations = pgTable('evaluations', {
  id: text('id').primaryKey(),
  nomorTiket: text('nomor_tiket').notNull(),
  qaId: text('qa_id').notNull(),
  qaName: text('qa_name').notNull(),
  tanggalSampling: text('tanggal_sampling').notNull(),
  sampledAt: text('sampled_at'),
  sampledAtMs: bigint('sampled_at_ms', { mode: 'number' }),
  nilaiAwal: doublePrecision('nilai_awal').notNull(),
  nilaiFinal: doublePrecision('nilai_final').notNull(),
  catatanAwalQa: text('catatan_awal_qa').notNull(),
  status: text('status').notNull(),
  isAiEvaluated: boolean('is_ai_evaluated').notNull().default(false),
  isCalibrated: boolean('is_calibrated').notNull().default(false),
  calibrationId: text('calibration_id'),
  petugasTeam: text('petugas_team'),
  rebuttalBaseDate: text('rebuttal_base_date'),
  payload: jsonb('payload').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const calibrations = pgTable('calibrations', {
  id: text('id').primaryKey(),
  samplingEvaluationId: text('sampling_evaluation_id').notNull(),
  nomorTiket: text('nomor_tiket').notNull(),
  qaId: text('qa_id').notNull(),
  qaName: text('qa_name').notNull(),
  calibratorId: text('calibrator_id').notNull(),
  calibratorName: text('calibrator_name').notNull(),
  calibratorRole: text('calibrator_role').notNull(),
  tanggalKalibrasi: text('tanggal_kalibrasi').notNull(),
  nilaiSamplingQa: doublePrecision('nilai_sampling_qa').notNull(),
  nilaiKalibrasi: doublePrecision('nilai_kalibrasi').notNull(),
  persentaseKesesuaian: doublePrecision('persentase_kesesuaian').notNull(),
  selisihNilai: doublePrecision('selisih_nilai').notNull(),
  payload: jsonb('payload').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const sheetSyncLogs = pgTable('sheet_sync_logs', {
  id: serial('id').primaryKey(),
  sourceName: text('source_name').notNull(),
  sourceUrl: text('source_url'),
  syncMode: text('sync_mode').notNull(),
  rowCount: integer('row_count').notNull().default(0),
  addedCount: integer('added_count').notNull().default(0),
  syncedBy: text('synced_by'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});
