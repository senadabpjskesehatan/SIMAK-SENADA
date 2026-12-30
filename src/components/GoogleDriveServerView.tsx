import React, { useCallback, useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  Database,
  RefreshCw,
  CheckCircle2,
  FileSpreadsheet,
  Users,
  Sliders,
  GitCompare,
  ClipboardCheck,
  Ticket as TicketIcon,
  Clock,
  ShieldCheck,
  ArrowRight,
  Trash2,
  Loader2,
  AlertTriangle,
  X,
} from 'lucide-react';
import { formatJakartaTime } from '../utils/dateUtils';

interface SyncLogRow {
  id: number;
  sourceName: string;
  sourceUrl: string | null;
  syncMode: string;
  rowCount: number;
  addedCount: number;
  syncedBy: string | null;
  createdAt: string;
}

const MODE_LABELS: Record<string, string> = {
  use_data: 'Ganti Data (Pertahankan Sampling)',
  append_data: 'Tambah Data Baru',
  clear_unsampled: 'Hapus Belum Sampling',
  initial_migration: 'Migrasi Awal',
};

export const GoogleDriveServerView: React.FC = () => {
  const {
    tickets,
    evaluations,
    calibrations,
    users,
    indicators,
    sheetConfig,
    syncFirebaseCloudData,
    setActiveTab,
    deduplicateExistingTickets,
    currentUser,
  } = useApp();

  const [logs, setLogs] = useState<SyncLogRow[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SyncLogRow | null>(null);
  const [deletingLogId, setDeletingLogId] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ success: boolean; message: string } | null>(null);

  const loadSyncLogs = useCallback(async () => {
    setIsLoadingLogs(true);
    try {
      const res = await fetch('/api/data/sync-logs?limit=25');
      if (!res.ok) return;
      const json = await res.json();
      if (json?.success && Array.isArray(json.logs)) {
        setLogs(json.logs);
      }
    } catch {
      // Ignore transient network errors
    } finally {
      setIsLoadingLogs(false);
    }
  }, []);

  useEffect(() => {
    loadSyncLogs();
  }, [loadSyncLogs, sheetConfig.syncRevision]);

  const handleRefreshAll = async () => {
    setIsRefreshing(true);
    setNotice(null);
    try {
      const res = await syncFirebaseCloudData();
      await loadSyncLogs();
      setNotice({ success: res.success, message: res.message });
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleDeduplicate = async () => {
    setIsRefreshing(true);
    setNotice(null);
    try {
      const res = await deduplicateExistingTickets();
      setNotice({ success: res.success, message: res.message });
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleConfirmDeleteLog = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeletingLogId(target.id);
    setNotice(null);
    try {
      const res = await fetch(`/api/data/sync-logs/${target.id}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setNotice({
          success: false,
          message: json?.error || 'Gagal menghapus catatan riwayat sinkronisasi.',
        });
        return;
      }
      setLogs((prev) => prev.filter((item) => item.id !== target.id));
      setDeleteTarget(null);
      setNotice({
        success: true,
        message: 'Catatan riwayat sinkronisasi berhasil dihapus. Data tiket dan hasil sampling tetap aman.',
      });
    } catch {
      setNotice({
        success: false,
        message: 'Terjadi kendala jaringan saat menghapus catatan riwayat sinkronisasi.',
      });
    } finally {
      setDeletingLogId(null);
    }
  };

  const sampledCount = tickets.filter((t) => Boolean(t.sampled)).length;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-teal-900 via-teal-800 to-slate-900 rounded-2xl p-6 text-white shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="p-3 rounded-2xl bg-white/10 text-emerald-300 shrink-0">
              <Database className="w-7 h-7" />
            </div>
            <div>
              <h1 className="text-xl font-extrabold tracking-tight">
                Penyimpanan Terpusat Cloud SQL
              </h1>
              <p className="text-xs text-teal-100/90 mt-1 max-w-2xl leading-relaxed">
                Seluruh data hasil sinkronisasi Google Sheet, unggahan Excel, hasil sampling QA,
                sanggahan, kalibrasi, indikator, dan akun pengguna disimpan secara terpusat pada
                satu server Cloud SQL. Semua pengguna dan perangkat langsung membaca data terbaru
                tanpa perlu login Gmail.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefreshAll}
              disabled={isRefreshing}
              title="Ambil data terbaru dari Cloud SQL dan samakan ke semua perangkat & pengguna aktif"
              className="px-4 py-2.5 bg-white text-teal-900 hover:bg-teal-50 disabled:opacity-60 rounded-xl text-xs font-bold flex items-center gap-2 cursor-pointer transition shadow-xs"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              {isRefreshing ? 'Menyinkronkan...' : 'Segarkan Data'}
            </button>
            {currentUser?.role === 'qa' && (
              <button
                type="button"
                onClick={() => setActiveTab('google-sheet')}
                className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-2 cursor-pointer transition"
              >
                <FileSpreadsheet className="w-4 h-4" />
                Sinkron Google Sheet
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {notice && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
            notice.success
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-rose-50 text-rose-800 border-rose-200'
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{notice.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-xs font-bold opacity-70 hover:opacity-100 cursor-pointer"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center gap-2 text-slate-500 text-xs font-medium">
            <TicketIcon className="w-4 h-4 text-teal-600" />
            Total Tiket
          </div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1.5">
            {tickets.length.toLocaleString('id-ID')}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {sampledCount.toLocaleString('id-ID')} sudah disampling
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center gap-2 text-slate-500 text-xs font-medium">
            <ClipboardCheck className="w-4 h-4 text-blue-600" />
            Hasil Sampling
          </div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1.5">
            {evaluations.length.toLocaleString('id-ID')}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Tersimpan permanen</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center gap-2 text-slate-500 text-xs font-medium">
            <GitCompare className="w-4 h-4 text-indigo-600" />
            Kalibrasi Mutu
          </div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1.5">
            {calibrations.length.toLocaleString('id-ID')}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Tersimpan permanen</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center gap-2 text-slate-500 text-xs font-medium">
            <Users className="w-4 h-4 text-emerald-600" />
            Pengguna
          </div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1.5">
            {users.length.toLocaleString('id-ID')}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Seluruh hak akses</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center gap-2 text-slate-500 text-xs font-medium">
            <Sliders className="w-4 h-4 text-amber-600" />
            Indikator SOP
          </div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1.5">
            {indicators.length.toLocaleString('id-ID')}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Aktif digunakan</div>
        </div>
      </div>

      {/* Info & Maintenance */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <ShieldCheck className="w-5 h-5 text-teal-700" />
            Keunggulan Penyimpanan Tunggal Cloud SQL
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-600">
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
              <div className="font-bold text-slate-800">Satu Sumber Data Terpadu</div>
              <p className="mt-1 leading-relaxed">
                Seluruh data dari Google Sheet dan file Excel langsung tersimpan pada satu basis
                data Cloud SQL tanpa bergantung pada Firestore atau Google Drive.
              </p>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
              <div className="font-bold text-slate-800">Sinkron Real-Time Lintas Perangkat</div>
              <p className="mt-1 leading-relaxed">
                Perubahan oleh QA, Petugas, Team Leader, Pimpinan Pusat, atau Admin langsung
                muncul di perangkat lain secara otomatis.
              </p>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs flex flex-col justify-between gap-3">
          <div>
            <div className="text-sm font-bold text-slate-900">Pemeliharaan Data</div>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Rentang tanggal tiket aktif:{' '}
              <strong className="text-slate-700">{sheetConfig.dateRange || '-'}</strong>
            </p>
            {sheetConfig.lastSyncedAt && (
              <p className="text-xs text-slate-500 mt-1">
                Sinkron terakhir:{' '}
                <strong className="text-slate-700">{sheetConfig.lastSyncedAt}</strong>
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={handleDeduplicate}
            disabled={isRefreshing}
            className="w-full px-3.5 py-2.5 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-slate-800 rounded-xl text-xs font-bold cursor-pointer transition"
          >
            Periksa &amp; Bersihkan Duplikat Tiket
          </button>
        </div>
      </div>

      {/* Sync History Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-teal-700" />
            <h2 className="text-sm font-bold text-slate-900">Riwayat Sinkronisasi Data</h2>
          </div>
          <button
            type="button"
            onClick={loadSyncLogs}
            disabled={isLoadingLogs}
            className="text-xs font-semibold text-teal-700 hover:text-teal-900 cursor-pointer"
          >
            {isLoadingLogs ? 'Memuat...' : 'Muat Ulang'}
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-100">
              <tr>
                <th className="py-2.5 px-4 font-bold">Waktu</th>
                <th className="py-2.5 px-4 font-bold">Sumber</th>
                <th className="py-2.5 px-4 font-bold">Metode</th>
                <th className="py-2.5 px-4 font-bold text-right">Baris Diproses</th>
                <th className="py-2.5 px-4 font-bold text-right">Ditambahkan</th>
                <th className="py-2.5 px-4 font-bold">Oleh</th>
                <th className="py-2.5 px-4 font-bold text-center w-16">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-400">
                    Belum ada riwayat sinkronisasi yang tercatat.
                  </td>
                </tr>
              ) : (
                logs.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 whitespace-nowrap font-mono text-[11px] text-slate-500">
                      {formatJakartaTime(new Date(row.createdAt))}
                    </td>
                    <td className="py-2.5 px-4 font-semibold text-slate-800 max-w-xs truncate">
                      {row.sourceName}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      {MODE_LABELS[row.syncMode] || row.syncMode}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono">
                      {row.rowCount.toLocaleString('id-ID')}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-emerald-700 font-semibold">
                      {row.addedCount.toLocaleString('id-ID')}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap text-slate-600">
                      {row.syncedBy || '-'}
                    </td>
                    <td className="py-2.5 px-4 text-center whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(row)}
                        disabled={deletingLogId === row.id}
                        title="Hapus catatan riwayat"
                        aria-label={`Hapus riwayat sinkronisasi ${row.sourceName}`}
                        className="inline-flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-50 transition cursor-pointer"
                      >
                        {deletingLogId === row.id ? (
                          <Loader2 className="w-4 h-4 animate-spin text-rose-500" />
                        ) : (
                          <Trash2 className="w-4 h-4" />
                        )}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Delete Sync Log Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-rose-50 text-rose-600">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-slate-900">Hapus Riwayat Sinkronisasi</h3>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deletingLogId !== null}
                aria-label="Tutup dialog"
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-600 leading-relaxed">
              <p>
                Apakah Anda yakin ingin menghapus catatan riwayat sinkronisasi berikut?
              </p>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1 text-[11px]">
                <div className="font-bold text-slate-800">{deleteTarget.sourceName}</div>
                <div className="text-slate-500 font-mono">
                  {formatJakartaTime(new Date(deleteTarget.createdAt))}
                </div>
                <div className="text-slate-600">
                  {MODE_LABELS[deleteTarget.syncMode] || deleteTarget.syncMode} &middot;{' '}
                  {deleteTarget.rowCount.toLocaleString('id-ID')} baris diproses
                </div>
              </div>
              <p className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200/70 rounded-xl px-3 py-2">
                Hanya catatan riwayat yang dihapus. Data tiket, hasil sampling, dan evaluasi tetap
                aman tersimpan di Cloud SQL.
              </p>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deletingLogId !== null}
                className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50 transition"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteLog}
                disabled={deletingLogId !== null}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-60 transition"
              >
                {deletingLogId !== null ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Menghapus...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    Hapus Riwayat
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
