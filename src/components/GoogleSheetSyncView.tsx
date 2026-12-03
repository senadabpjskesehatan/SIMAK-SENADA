import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import {
  FileSpreadsheet,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Link2,
  Download,
  Search,
  Info,
  Users,
  Calendar,
  Layers,
  ChevronLeft,
  ChevronRight,
  Eye,
  X,
  ArrowRight,
  Database,
  Check,
  Sparkles,
  Upload,
  Trash2,
  AlertTriangle,
  Cloud,
  HardDriveUpload,
  LogOut,
  ExternalLink,
  Globe,
} from 'lucide-react';
import { generateSampleGoogleSheetCSV, cleanCategory } from '../utils/csvParser';
import { formatJakartaTime } from '../utils/dateUtils';
import { Ticket } from '../types';

export const GoogleSheetSyncView: React.FC = () => {
  const {
    sheetConfig,
    isHydratingRemoteSync,
    syncGoogleSheet,
    importExcelFile,
    loadSampleSheetData,
    clearSyncedData,
    saveCurrentSyncToGoogleDrive,
    loadSyncedFromGoogleDrive,
    syncFromRemoteConfig,
    deleteDriveSyncBackup,
    tickets,
    evaluations,
    calibrations,
    driveUser,
    driveTokenActive,
    hasPendingDriveSync,
    connectGoogleDrive,
    disconnectGoogleDrive,
    setActiveTab,
  } = useApp();

  // Input state for Google Sheet URL
  const [inputUrl, setInputUrl] = useState(sheetConfig.url || '');
  const excelFileInputRef = useRef<HTMLInputElement>(null);

  // Sync inputUrl when remote config changes
  useEffect(() => {
    if (sheetConfig.url && sheetConfig.url.startsWith('https://')) {
      setInputUrl(sheetConfig.url);
    } else if (sheetConfig.status === 'cleared' && !sheetConfig.url) {
      setInputUrl('');
    }
  }, [sheetConfig.url, sheetConfig.status]);

  // Google Drive Cloud Sync UI busy & modal states
  const [isDriveBusy, setIsDriveBusy] = useState(false);
  const [showDriveSaveConfirmModal, setShowDriveSaveConfirmModal] = useState(false);
  const [showDriveDeleteConfirmModal, setShowDriveDeleteConfirmModal] = useState(false);

  // Delete sync modal states
  const [showDeleteSyncModal, setShowDeleteSyncModal] = useState(false);
  const [deleteSyncScope, setDeleteSyncScope] = useState<'unsampled_only' | 'all_synced'>('all_synced');
  const [alsoDeleteDriveBackup, setAlsoDeleteDriveBackup] = useState(false);
  const [isDeletingSync, setIsDeletingSync] = useState(false);

  // Sync / Loading Progress states
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState<number>(0);
  const [syncStepText, setSyncStepText] = useState<string>('');
  const [syncStatus, setSyncStatus] = useState<{
    success: boolean;
    message: string;
    count?: number;
    source?: string;
  } | null>(null);

  // Detail Modal inspection
  const [inspectTicket, setInspectTicket] = useState<Ticket | null>(null);

  // Table filter & pagination
  const [previewSearch, setPreviewSearch] = useState('');
  const [previewCategory, setPreviewCategory] = useState<string>('all');
  const [previewSampledFilter, setPreviewSampledFilter] = useState<string>('all');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);

  // Sync Steps Definition for the Progress UI
  const progressSteps = [
    { id: 1, label: 'Koneksi Sumber Data', minPercent: 15 },
    { id: 2, label: 'Pembacaan Lembar Kerja', minPercent: 40 },
    { id: 3, label: 'Pemetaan 9 Kolom Standar', minPercent: 65 },
    { id: 4, label: 'Validasi & Penyimpanan', minPercent: 85 },
  ];

  // Handler for Google Sheet URL Sync
  const handleSyncGoogleSheet = async (e: React.FormEvent, mode: 'use_data' | 'append_data' = 'use_data') => {
    e.preventDefault();
    if (!inputUrl.trim()) return;

    setIsSyncing(true);
    setSyncProgress(5);
    setSyncStepText(mode === 'use_data' ? 'Memulai sinkronisasi (Gunakan Data)...' : 'Memulai sinkronisasi (Tambah Data)...');
    setSyncStatus(null);

    const result = await syncGoogleSheet(inputUrl.trim(), mode, (pct, text) => {
      setSyncProgress(pct);
      setSyncStepText(text);
    });

    setIsSyncing(false);
    setSyncStatus({
      success: result.success,
      message: result.message,
      count: result.count,
      source: mode === 'use_data' ? 'Gunakan Data (Perbarui Server)' : 'Tambah Data (Append Tanpa Duplikasi)',
    });
    setCurrentPage(1);
  };

  // Handler for Excel / CSV File Upload
  const handleExcelUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsSyncing(true);
    setSyncProgress(10);
    setSyncStepText(`Membaca berkas Excel: ${file.name}...`);
    setSyncStatus(null);

    const result = await importExcelFile(file, (pct, text) => {
      setSyncProgress(pct);
      setSyncStepText(text);
    });

    setIsSyncing(false);
    setSyncStatus({
      success: result.success,
      message: result.message,
      count: result.count,
      source: `Upload Berkas Excel (${file.name})`,
    });
    setCurrentPage(1);
    if (excelFileInputRef.current) {
      excelFileInputRef.current.value = '';
    }
  };

  // Handler for Loading Sample Dataset
  const handleLoadSample = async () => {
    setIsSyncing(true);
    setSyncProgress(10);
    setSyncStepText('Memulai sinkronisasi data simulasi BPJS Kesehatan...');
    setSyncStatus(null);

    const result = await loadSampleSheetData((pct, text) => {
      setSyncProgress(pct);
      setSyncStepText(text);
    });

    setIsSyncing(false);
    setSyncStatus({
      success: true,
      message: result.message,
      count: result.count,
      source: 'Template Simulasi BPJS',
    });
    setCurrentPage(1);
  };

  // Download format CSV sample
  const handleDownloadSampleCSV = () => {
    const csvContent = generateSampleGoogleSheetCSV();
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', 'format_standar_tiket_senada_bpjs.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const hasSyncedData =
    tickets.length > 0 ||
    Boolean(sheetConfig.lastSyncedAt) ||
    Boolean(sheetConfig.url) ||
    Boolean(sheetConfig.driveFileId);

  const handleOpenDeleteSyncModal = () => {
    setDeleteSyncScope(statistics.sampledCount > 0 ? 'unsampled_only' : 'all_synced');
    setAlsoDeleteDriveBackup(false);
    setShowDeleteSyncModal(true);
  };

  const handleConfirmDeleteSync = async () => {
    setIsDeletingSync(true);
    try {
      const effectiveScope = statistics.sampledCount > 0 ? deleteSyncScope : 'all_synced';
      const result = await clearSyncedData(effectiveScope, alsoDeleteDriveBackup && driveTokenActive);
      if (result.remainingCount === 0) {
        setInputUrl('');
      }
      setSyncStatus({
        success: true,
        message: result.message,
        count: result.remainingCount,
        source: 'Hapus Data Sinkron',
      });
      setCurrentPage(1);
      setShowDeleteSyncModal(false);
    } finally {
      setIsDeletingSync(false);
    }
  };

  // Google Drive Cloud Sync Handlers
  const handleGoogleDriveSignIn = async () => {
    setIsDriveBusy(true);
    setSyncStatus(null);
    try {
      const res = await connectGoogleDrive();
      setSyncStatus({
        success: res.success,
        message: res.message,
        source: 'Otentikasi Google Drive',
      });
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handleGoogleDriveSignOut = async () => {
    setIsDriveBusy(true);
    try {
      await disconnectGoogleDrive();
      setSyncStatus({
        success: true,
        message: 'Koneksi akun Google Drive telah diputuskan dari sesi ini.',
        source: 'Google Drive Cloud Sync',
      });
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handleConfirmSaveToDrive = async () => {
    setIsDriveBusy(true);
    try {
      const res = await saveCurrentSyncToGoogleDrive();
      setShowDriveSaveConfirmModal(false);
      setSyncStatus({
        success: res.success,
        message: res.message,
        count: tickets.length,
        source: 'Google Drive Cloud Sync',
      });
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handleLoadFromDrive = async () => {
    setIsDriveBusy(true);
    setSyncStatus(null);
    try {
      const res = await loadSyncedFromGoogleDrive();
      setSyncStatus({
        success: res.success,
        message: res.message,
        count: res.count,
        source: 'Muat dari Google Drive',
      });
      setCurrentPage(1);
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handleRefreshCrossDevice = async () => {
    setIsDriveBusy(true);
    setSyncStatus(null);
    try {
      const res = await syncFromRemoteConfig();
      setSyncStatus({
        success: res.success,
        message: res.message,
        count: res.count,
        source: 'Sinkronisasi Lintas Perangkat & IP',
      });
      setCurrentPage(1);
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handleConfirmDeleteDriveFile = async () => {
    setIsDriveBusy(true);
    try {
      const res = await deleteDriveSyncBackup();
      setShowDriveDeleteConfirmModal(false);
      setSyncStatus({
        success: res.success,
        message: res.message,
        source: 'Hapus File Google Drive',
      });
    } finally {
      setIsDriveBusy(false);
    }
  };

  // Quick statistics calculated from active tickets
  const statistics = useMemo(() => {
    const total = tickets.length;
    const catCounts: Record<string, number> = {};
    tickets.forEach((t) => {
      const c = cleanCategory(t.kategori);
      if (c) catCounts[c] = (catCounts[c] || 0) + 1;
    });

    const standardOrder: Record<string, number> = { 'Informasi': 1, 'Permintaan': 2, 'Pengaduan': 3 };
    const categories = Object.keys(catCounts).sort(
      (a, b) => (standardOrder[a] || 99) - (standardOrder[b] || 99) || a.localeCompare(b)
    );

    const infoCount = catCounts['Informasi'] || 0;
    const permintaanCount = catCounts['Permintaan'] || 0;
    const pengaduanCount = catCounts['Pengaduan'] || 0;
    const uniqueAgents = Array.from(new Set(tickets.map((t) => t.namaPetugas).filter(Boolean)));
    const dates = tickets.map((t) => t.tanggalTiket).filter(Boolean).sort();
    const minDate = dates[0] || '-';
    const maxDate = dates[dates.length - 1] || '-';
    const sampledCount = tickets.filter((t) => t.sampled).length;

    return {
      total,
      infoCount,
      permintaanCount,
      pengaduanCount,
      catCounts,
      categories,
      agentCount: uniqueAgents.length,
      dateRange: minDate === maxDate ? minDate : `${minDate} s.d. ${maxDate}`,
      sampledCount,
    };
  }, [tickets]);

  // Filtered Preview Data
  const filteredPreview = useMemo(() => {
    return tickets.filter((t) => {
      if (previewSearch.trim()) {
        const q = previewSearch.toLowerCase();
        const matches =
          t.nomorTiket.toLowerCase().includes(q) ||
          t.namaPetugas.toLowerCase().includes(q) ||
          t.pokokMasalah.toLowerCase().includes(q) ||
          t.topikMasalah.toLowerCase().includes(q) ||
          t.isiKeluhan.toLowerCase().includes(q) ||
          t.isiJawaban.toLowerCase().includes(q);
        if (!matches) return false;
      }
      if (previewCategory !== 'all') {
        if (cleanCategory(t.kategori) !== previewCategory) return false;
      }
      if (previewSampledFilter !== 'all') {
        const isSampled = previewSampledFilter === 'sampled';
        if (Boolean(t.sampled) !== isSampled) return false;
      }
      return true;
    });
  }, [tickets, previewSearch, previewCategory, previewSampledFilter]);

  // Pagination
  const totalPages = Math.max(1, Math.ceil(filteredPreview.length / pageSize));
  const paginatedTickets = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredPreview.slice(start, start + pageSize);
  }, [filteredPreview, currentPage, pageSize]);

  const requiredColumns = [
    { name: 'nomor tiket', desc: 'Identitas unik tiket (contoh: TKT-2025-001, No Tiket, ID)' },
    { name: 'tanggal tiket', desc: 'Tanggal pelaporan (YYYY-MM-DD atau format tanggal Excel)' },
    { name: 'kategori', desc: 'Informasi, Permintaan, atau Pengaduan' },
    { name: 'pokok masalah', desc: 'Substansi masalah (contoh: Pelayanan Faskes, Iuran)' },
    { name: 'topik masalah', desc: 'Rincian spesifik masalah (contoh: Antrean, REHAB)' },
    { name: 'isi keluhan', desc: 'Teks pesan/pertanyaan lengkap dari peserta masyarakat' },
    { name: 'isi jawaban', desc: 'Teks lengkap respons/jawaban yang diberikan petugas' },
    { name: 'rating', desc: 'Rating kepuasan peserta (skala 1 s.d. 5 bintang)' },
    { name: 'nama petugas', desc: 'Nama lengkap petugas/agent yang menjawab tiket' },
  ];

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Header Banner */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="flex items-start gap-3.5">
            <span className="p-2.5 rounded-xl bg-gradient-to-br from-emerald-600 to-teal-700 text-white shadow-xs">
              <FileSpreadsheet className="w-6 h-6" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold text-slate-900">
                  Sinkronisasi Data Google Sheet Resmi
                </h1>
                <span className="px-2 py-0.5 text-[10px] font-bold bg-emerald-100 text-emerald-800 rounded-full">
                  Google Sheets Only
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1 max-w-2xl leading-relaxed">
                Input dan sinkronisasi data layanan informasi dan pengaduan dilakukan secara eksklusif melalui tautan Google Sheet publik. Data yang tersinkronisasi akan tetap tersimpan aman meskipun sesi berakhir atau peramban ditutup.
              </p>
            </div>
          </div>

        </div>

        {/* Quick KPI stats strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5 pt-5 border-t border-slate-100">
          <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
            <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
              <Database className="w-3.5 h-3.5 text-teal-600" />
              Total Tiket Aktif
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5">
              {statistics.total.toLocaleString()}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">
              {statistics.sampledCount} sudah disampling
            </div>
          </div>

          <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
            <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
              <Users className="w-3.5 h-3.5 text-blue-600" />
              Petugas Terdata
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5">
              {statistics.agentCount} Petugas
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">
              Siap untuk sampling
            </div>
          </div>

          <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
            <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
              <Layers className="w-3.5 h-3.5 text-indigo-600" />
              Komposisi Kategori
            </div>
            <div className="text-xs font-bold text-slate-800 mt-1 flex flex-wrap items-center gap-1.5">
              <span className="text-blue-600 font-semibold">{statistics.infoCount} Info</span>
              <span className="text-slate-300">·</span>
              <span className="text-amber-600 font-semibold">{statistics.permintaanCount} Permintaan</span>
              <span className="text-slate-300">·</span>
              <span className="text-rose-600 font-semibold">{statistics.pengaduanCount} Pengaduan</span>
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">
              3 Kategori Resmi Standar BPJS
            </div>
          </div>

          <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
            <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-amber-600" />
              Rentang Tanggal (Periode Sinkron)
            </div>
            <div className="text-xs font-bold text-slate-900 mt-1 truncate" title={sheetConfig.dateRange || statistics.dateRange}>
              {sheetConfig.dateRange || statistics.dateRange || '-'}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">
              {sheetConfig.lastSyncedAt ? `Sinkron: ${formatJakartaTime(new Date(sheetConfig.lastSyncedAt))}` : 'Belum disinkronkan'}
            </div>
          </div>
        </div>
      </div>

      {/* Persistent Synced Data Status & Re-sync Button */}
      {sheetConfig.lastSyncedAt && (
        <div className="bg-gradient-to-r from-emerald-900 via-teal-900 to-slate-900 text-white rounded-2xl p-5 shadow-sm flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <span className="p-2.5 rounded-xl bg-white/10 text-emerald-300">
              <CheckCircle2 className="w-6 h-6" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">Data Tersimpan Permanen</span>
                <span className="px-2 py-0.5 text-[10px] font-semibold bg-white/10 rounded-full text-white">
                  {sheetConfig.totalSyncedRows} Tiket Aktif
                </span>
              </div>
              <div className="text-sm font-semibold text-white mt-1 font-mono truncate max-w-lg" title={sheetConfig.url}>
                {sheetConfig.url}
              </div>
              <p className="text-[11px] text-slate-300 mt-0.5">
                Terakhir disinkronkan pada {sheetConfig.lastSyncedAt}. Data tetap tersimpan aman meskipun web ditutup atau akun keluar (logout).
              </p>
            </div>
          </div>

          <button
            onClick={() => {
              if (sheetConfig.url && sheetConfig.url.startsWith('https://')) {
                setIsSyncing(true);
                setSyncProgress(10);
                setSyncStepText('Menjalankan sinkron ulang untuk menambahkan data baru...');
                syncGoogleSheet(sheetConfig.url, 'append_data', (pct: number, text: string) => {
                  setSyncProgress(pct);
                  setSyncStepText(text);
                }).then((res) => {
                  setIsSyncing(false);
                  setSyncStatus({
                    success: res.success,
                    message: res.message,
                    count: res.count,
                    source: 'Sinkron Ulang Google Sheet',
                  });
                });
              } else {
                setSyncStatus({
                  success: false,
                  message: 'Silakan masukkan URL Google Sheet yang valid terlebih dahulu.',
                  source: 'Sinkron Ulang Google Sheet',
                });
              }
            }}
            disabled={isSyncing}
            className="px-5 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs rounded-xl shadow-md flex items-center gap-2 transition shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
            {isSyncing ? 'Menyinkron Ulang...' : 'Sinkron Ulang Data (Tambah Baru)'}
          </button>
        </div>
      )}

      {/* Google Sheet Sync Form Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-2xs space-y-5">
        <form onSubmit={handleSyncGoogleSheet} className="space-y-4">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Link2 className="w-4 h-4 text-emerald-600" />
                Tautan Google Sheet Publik atau Webservice (Apps Script)
              </h3>
              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold border border-emerald-200">
                  Google Sheet
                </span>
                <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-semibold border border-blue-200">
                  Webservice (JSON/CSV)
                </span>
              </div>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Masukkan tautan Google Sheet publik atau URL Webservice Google Apps Script (<code className="font-mono text-emerald-700">/exec</code>). Pastikan akses disetel ke <em>&quot;Siapa saja yang memiliki link (Anyone)&quot;</em>.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center gap-2.5">
            <div className="relative w-full">
              <input
                type="url"
                required
                value={inputUrl}
                onChange={(e) => setInputUrl(e.target.value)}
                placeholder="https://docs.google.com/spreadsheets/d/... atau https://script.google.com/macros/s/.../exec"
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-emerald-500 font-mono shadow-2xs"
              />
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
              <button
                type="button"
                onClick={(e) => handleSyncGoogleSheet(e, 'use_data')}
                disabled={isSyncing}
                className="px-4 py-2.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center justify-center gap-1.5 transition cursor-pointer shrink-0"
                title="Simpan & ganti data baru di server. Data yang sudah disampling/dikalibrasi tetap aman."
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                {isSyncing ? 'Memproses...' : 'Gunakan Data'}
              </button>
              <button
                type="button"
                onClick={(e) => handleSyncGoogleSheet(e, 'append_data')}
                disabled={isSyncing}
                className="hidden px-4 py-2.5 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs items-center justify-center gap-1.5 transition cursor-pointer shrink-0"
                title="Menambahkan data sampling baru tanpa duplikasi berdasarkan nomor tiket & tanggal tiket."
              >
                <Layers className="w-3.5 h-3.5" />
                Tambah Data
              </button>
              <button
                type="button"
                onClick={handleOpenDeleteSyncModal}
                disabled={isSyncing || isDeletingSync || !hasSyncedData}
                className="px-4 py-2.5 bg-rose-50 hover:bg-rose-100 disabled:opacity-40 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold shadow-2xs flex items-center justify-center gap-1.5 transition cursor-pointer disabled:cursor-not-allowed shrink-0"
                title={
                  hasSyncedData
                    ? 'Hapus data tiket yang telah disinkronkan sebelumnya'
                    : 'Belum ada data hasil sinkronisasi untuk dihapus'
                }
              >
                <Trash2 className="w-3.5 h-3.5" />
                Hapus Sinkron
              </button>
            </div>
          </div>

          {/* Direct Excel File Upload Option */}
          <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200">
            <div className="flex items-center gap-2.5">
              <span className="p-2 rounded-lg bg-emerald-100 text-emerald-800 shrink-0">
                <FileSpreadsheet className="w-4 h-4" />
              </span>
              <div>
                <span className="text-xs font-bold text-slate-800 block">
                  Atau Unggah Berkas Excel (.xlsx, .xls) / CSV Langsung:
                </span>
                <span className="text-[11px] text-slate-500">
                  Data tiket otomatis tersimpan permanen dan terbaca identik pada menu Dashboard di seluruh perangkat, IP, dan jaringan lain.
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
              <input
                ref={excelFileInputRef}
                type="file"
                accept=".xlsx, .xls, .csv"
                onChange={handleExcelUpload}
                className="hidden"
                id="excel-tickets-upload-input"
              />
              <label
                htmlFor="excel-tickets-upload-input"
                className={`px-4 py-2 bg-white hover:bg-slate-50 border border-slate-300 hover:border-slate-400 text-slate-800 rounded-xl text-xs font-bold shadow-2xs flex items-center justify-center gap-1.5 cursor-pointer transition w-full sm:w-auto ${isSyncing ? 'opacity-50 pointer-events-none' : ''}`}
              >
                <Upload className="w-3.5 h-3.5 text-emerald-700" />
                Pilih Berkas Excel / CSV
              </label>
            </div>
          </div>

          {/* Quick Guidance Box for Google Sheet & Webservice */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            <div className="p-3 bg-emerald-50/70 border border-emerald-200/70 rounded-xl text-[11px] text-emerald-950 flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold text-emerald-900 block">Jika Menggunakan Link Google Sheet:</span>
                Pastikan tombol <strong>Bagikan (Share)</strong> diubah ke <em>&quot;Siapa saja yang memiliki link&quot;</em> sebagai <em>Pelihat (Viewer)</em> agar dapat diakses oleh sistem.
              </div>
            </div>

            <div className="p-3 bg-blue-50/70 border border-blue-200/70 rounded-xl text-[11px] text-blue-950 flex items-start gap-2.5">
              <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold text-blue-900 block">Jika Menggunakan Webservice Apps Script:</span>
                Buka editor Apps Script &gt; <strong>Deploy</strong> &gt; <strong>Manage deployments</strong> &gt; Edit &gt; Pastikan <em>Who has access</em> dipilih <strong>&quot;Anyone&quot; (Siapa saja)</strong> agar tidak diblokir halaman login Google.
              </div>
            </div>
          </div>

          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-700 space-y-2">
            <div className="flex items-center gap-2 font-bold text-slate-900">
              <Database className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Panduan Tombol Sinkronisasi Server (Terbaca di Semua User / Perangkat):</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <div className="p-2.5 rounded-lg bg-emerald-50/80 border border-emerald-200 text-emerald-950">
                <span className="font-bold flex items-center gap-1.5 text-emerald-900 mb-0.5">
                  <RefreshCw className="w-3.5 h-3.5 text-emerald-600" />
                  Tombol &quot;Gunakan Data&quot;:
                </span>
                Menyimpan data baru yang telah disinkron pada server dan langsung terbaca di user lain. Data baru akan mengganti data lama di server (hanya data yang belum disampling). Data yang telah disampling &amp; dikalibrasi tetap tersimpan aman di server.
              </div>
              <div className="p-2.5 rounded-lg bg-teal-50/80 border border-teal-200 text-teal-950">
                <span className="font-bold flex items-center gap-1.5 text-teal-900 mb-0.5">
                  <Layers className="w-3.5 h-3.5 text-teal-600" />
                  Tombol &quot;Tambah Data&quot;:
                </span>
                Melakukan penambahan data sampling baru. Data yang sebelumnya telah tersimpan di server tidak akan ditambahkan ulang agar tidak terjadi duplikasi data berdasarkan <strong>Nomor Tiket</strong> dan <strong>Tanggal Tiket</strong>.
              </div>
            </div>
            <p className="text-[11px] text-slate-600 pt-1">
              <strong>Penyimpanan Google Drive:</strong> Data tiket, hasil penilaian sampling QA, dan hasil kalibrasi mutu disimpan di <strong>Google Drive</strong> (<code className="font-mono text-blue-700">senada_cloud_data.json</code>) agar terbaca di semua perangkat, IP, dan user SENADA tanpa menyimpan catatan data ke Firebase.
            </p>
          </div>
        </form>

        {/* PROGRESS LOADING COMPONENT (User Request: "Buatkan progres loading") */}
        {isSyncing && (
          <div className="p-5 bg-gradient-to-br from-emerald-50/90 via-teal-50/80 to-white rounded-2xl border border-emerald-200 shadow-sm space-y-4 animate-in fade-in duration-300">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-emerald-700 text-white flex items-center justify-center shadow-xs">
                  <RefreshCw className="w-5 h-5 animate-spin" />
                </div>
                <div>
                  <h4 className="text-xs font-bold text-emerald-950 uppercase tracking-wider">
                    Sedang Memproses Sinkronisasi Google Sheet...
                  </h4>
                  <p className="text-xs font-medium text-emerald-800 mt-0.5">
                    {syncStepText || 'Menghubungkan ke sumber data...'}
                  </p>
                </div>
              </div>

              <div className="text-right">
                <span className="text-lg font-black text-emerald-800 tabular-nums">
                  {syncProgress}%
                </span>
                <p className="text-[10px] text-emerald-600 font-semibold">Progres Berjalan</p>
              </div>
            </div>

            {/* Animated Progress Bar */}
            <div className="w-full bg-emerald-100/70 h-2.5 rounded-full overflow-hidden p-0.5">
              <div
                className="bg-gradient-to-r from-teal-600 via-emerald-600 to-teal-500 h-full rounded-full transition-all duration-300 ease-out shadow-xs"
                style={{ width: `${Math.min(100, Math.max(5, syncProgress))}%` }}
              />
            </div>

            {/* 4-Step Checklist Indicators */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
              {progressSteps.map((step) => {
                const isPassed = syncProgress >= step.minPercent;
                const isCurrent = syncProgress < step.minPercent && (step.id === 1 || syncProgress >= progressSteps[step.id - 2]?.minPercent);
                return (
                  <div
                    key={step.id}
                    className={`p-2 rounded-xl border text-[11px] flex items-center gap-2 transition ${
                      isPassed
                        ? 'bg-white border-emerald-300 text-emerald-900 shadow-2xs font-bold'
                        : isCurrent
                        ? 'bg-white/80 border-teal-400 text-teal-800 animate-pulse font-semibold'
                        : 'bg-emerald-50/50 border-emerald-100 text-emerald-600/70'
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] shrink-0 font-bold ${
                        isPassed
                          ? 'bg-emerald-600 text-white'
                          : isCurrent
                          ? 'bg-teal-600 text-white'
                          : 'bg-emerald-200 text-emerald-700'
                      }`}
                    >
                      {isPassed ? <Check className="w-2.5 h-2.5 stroke-[3]" /> : step.id}
                    </div>
                    <span className="truncate">{step.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Sync Status Feedback Banner (Success or Error) */}
        {syncStatus && !isSyncing && (
          <div
            className={`p-4 rounded-2xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in fade-in duration-200 ${
              syncStatus.success
                ? 'bg-emerald-50/90 border-emerald-200 text-emerald-900'
                : 'bg-rose-50/90 border-rose-200 text-rose-900'
            }`}
          >
            <div className="flex items-start gap-3">
              {syncStatus.success ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              )}
              <div>
                <span className="font-bold text-sm block">
                  {syncStatus.success ? 'Sinkronisasi Berhasil!' : 'Kendala Sinkronisasi Data'}
                </span>
                <p className="mt-0.5 leading-relaxed text-slate-700">
                  {syncStatus.message}
                </p>
                {syncStatus.source && (
                  <span className="inline-block mt-1 text-[11px] font-semibold text-slate-500 bg-white/70 px-2 py-0.5 rounded-md border border-slate-200/60">
                    Sumber: {syncStatus.source}
                  </span>
                )}
              </div>
            </div>

            {syncStatus.success && (
              <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveTab('sampling')}
                  className="px-3.5 py-2 bg-emerald-800 hover:bg-emerald-900 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition cursor-pointer"
                >
                  Mulai Sampling Sekarang
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Cross-Device & Cross-IP Cloud Sync via Google Drive */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-2xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <span className="p-2.5 rounded-xl bg-gradient-to-br from-blue-500 to-teal-600 text-white shadow-xs shrink-0">
              <Cloud className="w-5 h-5" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  Sinkronisasi Cloud Lintas Perangkat &amp; Jaringan Publik (Google Drive)
                </h3>
                {sheetConfig.driveFileId ? (
                  <span className="px-2.5 py-0.5 text-[10px] font-bold bg-emerald-100 text-emerald-800 rounded-full border border-emerald-300 flex items-center gap-1.5 shadow-2xs">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                    Terhubung ke Google Drive
                  </span>
                ) : (
                  <span className="px-2.5 py-0.5 text-[10px] font-semibold bg-amber-50 text-amber-800 rounded-full border border-amber-200 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3 text-amber-600" />
                    Menunggu Sambungan Drive
                  </span>
                )}
                <span className="px-2 py-0.5 text-[10px] font-semibold bg-blue-50 text-blue-700 rounded-full border border-blue-200 flex items-center gap-1">
                  <Globe className="w-3 h-3 text-blue-600" />
                  Akses Publik &amp; Lintas IP Aktif
                </span>
                {driveTokenActive && (
                  <span className="px-2 py-0.5 text-[10px] font-bold bg-teal-50 text-teal-800 rounded-full border border-teal-200">
                    Otomatis Sync: alexandernorpa@gmail.com
                  </span>
                )}
                {hasPendingDriveSync && (
                  <span className="px-2 py-0.5 text-[10px] font-bold bg-amber-100 text-amber-800 rounded-full border border-amber-200 animate-pulse">
                    Ada Perubahan Siap Sync
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-1 max-w-2xl leading-relaxed">
                Setiap kali terdapat sinkronisasi data dari Google Sheet/Excel maupun penilaian sampling QA, data secara otomatis langsung terhubung dan tersimpan ke Google Drive (<span className="font-semibold text-slate-700">alexandernorpa@gmail.com</span>). Seluruh perubahan data dapat langsung diakses dari IP lain, perangkat mobile, maupun link deploy publik (Netlify).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefreshCrossDevice}
              disabled={isDriveBusy || isHydratingRemoteSync || isSyncing}
              className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 rounded-xl text-xs font-bold border border-slate-200 flex items-center gap-1.5 transition cursor-pointer"
              title="Muat ulang data tiket terbaru dari tautan Google Sheet atau Google Drive lintas perangkat"
            >
              <Globe className={`w-3.5 h-3.5 text-teal-700 ${isHydratingRemoteSync ? 'animate-spin' : ''}`} />
              {isHydratingRemoteSync ? 'Menyegarkan...' : 'Segarkan Data Lintas Perangkat'}
            </button>

            {!driveTokenActive ? (
              <button
                type="button"
                onClick={handleGoogleDriveSignIn}
                disabled={isDriveBusy}
                className="inline-flex items-center justify-center gap-2.5 px-4 py-2 bg-emerald-700 hover:bg-emerald-800 active:bg-emerald-900 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer"
                title="Hubungkan langsung ke Google Drive alexandernorpa@gmail.com tanpa kendala domain"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
                <span>{isDriveBusy ? 'Menghubungkan...' : 'Hubungkan Google Drive (alexandernorpa@gmail.com)'}</span>
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowDriveSaveConfirmModal(true)}
                  disabled={
                    isDriveBusy ||
                    (tickets.length === 0 &&
                      evaluations.length === 0 &&
                      calibrations.length === 0 &&
                      !sheetConfig.driveFileId)
                  }
                  className="px-3.5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition cursor-pointer"
                >
                  <HardDriveUpload className="w-3.5 h-3.5" />
                  Simpan Sekarang ke Drive
                </button>
                {sheetConfig.driveFileId && (
                  <>
                    <button
                      type="button"
                      onClick={handleLoadFromDrive}
                      disabled={isDriveBusy}
                      className="px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Muat dari Drive
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDriveDeleteConfirmModal(true)}
                      disabled={isDriveBusy}
                      className="px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Hapus File Drive
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={handleGoogleDriveSignOut}
                  disabled={isDriveBusy}
                  className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                  title="Putuskan sesi Google Drive"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Putuskan Google
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Realtime Cloud Sync & Public IP Accessibility Info Banner */}
        <div className="p-3.5 bg-gradient-to-r from-emerald-50 via-teal-50 to-blue-50 border border-emerald-200 rounded-xl text-[11px] text-emerald-950 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-2xs">
          <div className="flex items-start gap-2.5">
            <span className="p-1.5 rounded-lg bg-emerald-600 text-white shrink-0 mt-0.5">
              <Sparkles className="w-4 h-4" />
            </span>
            <div>
              <span className="font-bold text-emerald-950 block">
                Sinkronisasi Otomatis Google Drive Aktif untuk Semua Jaringan IP &amp; Publik
              </span>
              <p className="text-emerald-900/80 mt-0.5 leading-relaxed">
                Setiap data tiket baru, hasil sampling penilaian QA, catatan sanggahan, dan kalibrasi otomatis disinkronkan ke Google Drive (<code className="font-mono text-teal-900 font-bold">senada_cloud_data.json</code>). Berkas dibagikan dengan hak akses <em>&quot;Siapa saja yang memiliki tautan dapat membaca&quot;</em> sehingga perangkat dan IP lain langsung melihat perubahan data secara instan.
              </p>
            </div>
          </div>
          {sheetConfig.driveWebViewLink && (
            <a
              href={sheetConfig.driveWebViewLink}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 bg-white hover:bg-emerald-50 text-emerald-800 border border-emerald-300 font-bold rounded-lg shrink-0 flex items-center gap-1 shadow-2xs text-[11px] transition"
            >
              <ExternalLink className="w-3.5 h-3.5 text-emerald-600" />
              Buka File di Drive
            </a>
          )}
        </div>

        {(driveUser || sheetConfig.driveFileId || sheetConfig.syncedBy) && (
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-[11px]">
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">
              <span className="text-slate-400 block font-medium">Akun Google Aktif</span>
              <span className="font-bold text-slate-800 truncate block mt-0.5">
                {driveTokenActive && driveUser
                  ? driveUser.email || driveUser.displayName || 'alexandernorpa@gmail.com'
                  : 'alexandernorpa@gmail.com (Otomatis)'}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">
              <span className="text-slate-400 block font-medium">Status Berkas Google Drive</span>
              <div className="flex items-center gap-2 mt-0.5">
                <span className="font-bold text-slate-800 truncate">
                  {sheetConfig.driveFileId
                    ? `${sheetConfig.driveFileName || 'senada_cloud_data.json'}`
                    : 'Siap Disinkronkan'}
                </span>
                {sheetConfig.driveWebViewLink && (
                  <a
                    href={sheetConfig.driveWebViewLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-600 hover:text-blue-800 inline-flex items-center gap-0.5 shrink-0 font-semibold"
                  >
                    Buka <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">
              <span className="text-slate-400 block font-medium">Jangkauan Akses Jaringan</span>
              <span className="font-bold text-emerald-800 truncate block mt-0.5 flex items-center gap-1">
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                Semua IP &amp; Netlify (Publik)
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">
              <span className="text-slate-400 block font-medium">Sinkronisasi Terakhir</span>
              <span className="font-bold text-slate-800 truncate block mt-0.5">
                {sheetConfig.driveSyncedAt || sheetConfig.lastSyncedAt || '-'}
                {sheetConfig.syncedBy ? ` (${sheetConfig.syncedBy})` : ''}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* 9 Standard Columns Reference Cards */}
      <div className="bg-slate-50 rounded-2xl border border-slate-200 p-5 space-y-3">
        <div className="flex items-center gap-2 text-slate-800 font-bold text-xs uppercase tracking-wider">
          <Info className="w-4 h-4 text-teal-700" />
          Acuan 9 Kolom Standar Google Sheet BPJS Kesehatan
        </div>
        <p className="text-xs text-slate-600">
          Sistem secara cerdas mendeteksi sinonim nama kolom bahasa Indonesia (huruf besar/kecil, spasi, atau garis bawah). Pastikan spreadsheet Anda memuat kolom-kolom berikut:
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 pt-1">
          {requiredColumns.map((col, idx) => (
            <div key={col.name} className="bg-white p-3 rounded-xl border border-slate-200 text-xs shadow-2xs">
              <div className="flex items-center gap-1.5 font-bold text-slate-900 font-mono text-[11px]">
                <span className="w-4 h-4 rounded-full bg-teal-100 text-teal-800 text-[10px] flex items-center justify-center font-sans font-bold">
                  {idx + 1}
                </span>
                {col.name}
              </div>
              <p className="text-[10px] text-slate-500 mt-1 pl-5.5 leading-relaxed">
                {col.desc}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* PREVIEW SYNCHRONIZED TICKETS TABLE */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs space-y-4 p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-bold text-slate-900">
                Pratinjau Tiket Tersinkronisasi ({filteredPreview.length} Baris Ditemukan)
              </h3>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-teal-50 text-teal-700 border border-teal-200">
                Total {tickets.length} Tiket
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Data tiket tersimpan permanen dan siap digunakan untuk penarikan sampling acak oleh Quality Assurance
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Search Input */}
            <div className="relative min-w-[220px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={previewSearch}
                onChange={(e) => {
                  setPreviewSearch(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder="Cari no. tiket, petugas, masalah..."
                className="w-full pl-9 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            {/* Filter Category */}
            <select
              value={previewCategory}
              onChange={(e) => {
                setPreviewCategory(e.target.value);
                setCurrentPage(1);
              }}
              className="px-3 py-1.5 text-xs rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 font-medium text-slate-700"
            >
              <option value="all">Semua Kategori ({tickets.length})</option>
              {statistics.categories.map((cat, idx) => (
                <option key={`sync-cat-${cat}-${idx}`} value={cat}>
                  {cat} ({statistics.catCounts[cat] || 0})
                </option>
              ))}
            </select>

            {/* Filter Sampled Status */}
            <select
              value={previewSampledFilter}
              onChange={(e) => {
                setPreviewSampledFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="px-3 py-1.5 text-xs rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 font-medium text-slate-700"
            >
              <option value="all">Semua Status Sampling</option>
              <option value="unsampled">Belum Disampling</option>
              <option value="sampled">Sudah Disampling</option>
            </select>

            <button
              onClick={() => setActiveTab('sampling')}
              className="px-3.5 py-1.5 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs font-bold transition shrink-0 shadow-2xs cursor-pointer"
            >
              Buka Sampling QA
            </button>
          </div>
        </div>

        {/* Tickets Data Table */}
        {tickets.length === 0 ? (
          <div className="py-16 text-center bg-slate-50 rounded-xl border border-dashed border-slate-200 p-6 space-y-3">
            <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 mx-auto flex items-center justify-center">
              <FileSpreadsheet className="w-6 h-6" />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-700">Belum Ada Data Tiket yang Tersinkronkan</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
                Silakan masukkan tautan Google Sheet publik di atas atau klik tombol di bawah untuk memuat data sampel simulasi resmi.
              </p>
            </div>
            <div className="pt-2">
              <button
                onClick={handleLoadSample}
                className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold shadow-xs inline-flex items-center gap-1.5 transition cursor-pointer"
              >
                <Sparkles className="w-4 h-4 text-amber-300" />
                Muat Dataset Contoh Sekarang
              </button>
            </div>
          </div>
        ) : filteredPreview.length === 0 ? (
          <div className="py-12 text-center bg-slate-50 rounded-xl border border-slate-200 p-6 text-slate-500 text-xs">
            Tidak ditemukan data tiket yang cocok dengan kata kunci atau filter pencarian.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-600 uppercase tracking-wider">
                    <th className="py-3 px-3.5">No. Tiket</th>
                    <th className="py-3 px-3">Tanggal</th>
                    <th className="py-3 px-3">Kategori</th>
                    <th className="py-3 px-3">Pokok Masalah</th>
                    <th className="py-3 px-3">Petugas</th>
                    <th className="py-3 px-3 text-center">Rating</th>
                    <th className="py-3 px-3 text-center">Status Sampling</th>
                    <th className="py-3 px-3 text-center">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paginatedTickets.map((t, idx) => (
                    <tr key={`sync-tkt-${t.nomorTiket || 'row'}-${idx}`} className="hover:bg-slate-50/80 transition">
                      <td className="py-2.5 px-3.5 font-mono font-semibold text-slate-900 whitespace-nowrap">
                        {t.nomorTiket}
                      </td>
                      <td className="py-2.5 px-3 text-slate-500 whitespace-nowrap">
                        {t.tanggalTiket}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            t.kategori === 'Pengaduan'
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : t.kategori === 'Permintaan'
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'bg-blue-50 text-blue-700 border border-blue-200'
                          }`}
                        >
                          {t.kategori}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 max-w-[200px]">
                        <div className="font-medium truncate">{t.pokokMasalah}</div>
                        <div className="text-[10px] text-slate-400 truncate">{t.topikMasalah}</div>
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-slate-800 whitespace-nowrap">
                        {t.namaPetugas}
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <span className="font-bold text-amber-600 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                          {t.rating} ★
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        {t.sampled ? (
                          <span className="text-[10px] font-bold text-teal-800 bg-teal-50 px-2.5 py-0.5 rounded-full border border-teal-200">
                            Disampling
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">
                            Tersedia
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setInspectTicket(t)}
                          className="px-2.5 py-1 text-slate-700 hover:text-emerald-700 bg-slate-100 hover:bg-emerald-50 rounded-lg text-[11px] font-semibold flex items-center gap-1 mx-auto transition cursor-pointer"
                          title="Lihat keluhan dan jawaban lengkap"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Detail
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 text-xs text-slate-500">
              <div className="flex items-center gap-2">
                <span>Tampilkan</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setCurrentPage(1);
                  }}
                  className="px-2 py-1 text-xs rounded-lg border border-slate-200 bg-white"
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
                <span>baris per halaman (Menampilkan {Math.min(filteredPreview.length, (currentPage - 1) * pageSize + 1)} s.d. {Math.min(filteredPreview.length, currentPage * pageSize)} dari {filteredPreview.length})</span>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40 transition cursor-pointer"
                  title="Halaman Sebelumnya"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                <span className="px-3 py-1 font-semibold text-slate-700">
                  Halaman {currentPage} dari {totalPages}
                </span>

                <button
                  type="button"
                  disabled={currentPage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40 transition cursor-pointer"
                  title="Halaman Selanjutnya"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Detail Modal for Inspecting a Ticket's Full Content */}
      {inspectTicket && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full border border-slate-200 shadow-2xl p-6 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <span className="font-mono font-bold text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200 text-xs">
                  {inspectTicket.nomorTiket}
                </span>
                <span className="text-xs font-semibold text-slate-500">
                  {inspectTicket.tanggalTiket}
                </span>
              </div>
              <button
                onClick={() => setInspectTicket(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-100 text-xs">
              <div>
                <span className="text-[10px] text-slate-400 block font-medium">Petugas</span>
                <span className="font-bold text-slate-800">{inspectTicket.namaPetugas}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-medium">Kategori</span>
                <span className="font-bold text-slate-800">{inspectTicket.kategori}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-medium">Pokok Masalah</span>
                <span className="font-bold text-slate-800">{inspectTicket.pokokMasalah}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-medium">Rating Peserta</span>
                <span className="font-bold text-amber-600">{inspectTicket.rating} ★</span>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">
                  Isi Keluhan / Pertanyaan Peserta:
                </label>
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-800 leading-relaxed max-h-36 overflow-y-auto">
                  {inspectTicket.isiKeluhan}
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">
                  Isi Jawaban / Respons Petugas:
                </label>
                <div className="p-3 bg-emerald-50/50 rounded-xl border border-emerald-200 text-xs text-slate-900 leading-relaxed max-h-48 overflow-y-auto">
                  {inspectTicket.isiJawaban}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-slate-100">
              <span className="text-xs text-slate-400">
                Topik: {inspectTicket.topikMasalah}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setInspectTicket(null)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition cursor-pointer"
                >
                  Tutup
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInspectTicket(null);
                    setActiveTab('sampling');
                  }}
                  className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold transition shadow-xs cursor-pointer"
                >
                  Sampling Tiket Ini
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal: Hapus Data Sinkron */}
      {showDeleteSyncModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="bg-rose-900 px-5 py-4 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-rose-300" />
                <h3 className="text-sm font-bold">Konfirmasi Hapus Data Sinkron</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowDeleteSyncModal(false)}
                disabled={isDeletingSync}
                className="p-1 rounded-lg text-rose-200 hover:text-white hover:bg-rose-800 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-700">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Total tiket tersinkron saat ini:</span>
                  <strong className="text-slate-900">{tickets.length.toLocaleString()} tiket</strong>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Belum disampling:</span>
                  <strong className="text-emerald-700">
                    {Math.max(0, tickets.length - statistics.sampledCount).toLocaleString()} tiket
                  </strong>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Sudah disampling QA:</span>
                  <strong className="text-teal-700">{statistics.sampledCount.toLocaleString()} tiket</strong>
                </div>
              </div>

              {statistics.sampledCount > 0 ? (
                <div className="space-y-2">
                  <span className="font-bold text-slate-800 block">Pilih cakupan penghapusan:</span>
                  <label
                    className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition ${
                      deleteSyncScope === 'unsampled_only'
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="delete-sync-scope"
                      checked={deleteSyncScope === 'unsampled_only'}
                      onChange={() => setDeleteSyncScope('unsampled_only')}
                      className="mt-0.5 text-emerald-700"
                    />
                    <div>
                      <span className="font-bold block">Hapus Tiket Belum Disampling Saja (Disarankan)</span>
                      <span className="text-[11px] text-slate-600">
                        Menghapus {Math.max(0, tickets.length - statistics.sampledCount)} tiket baru hasil sinkron. Data tiket yang sudah disampling tetap dipertahankan.
                      </span>
                    </div>
                  </label>

                  <label
                    className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition ${
                      deleteSyncScope === 'all_synced'
                        ? 'bg-rose-50 border-rose-300 text-rose-950'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="delete-sync-scope"
                      checked={deleteSyncScope === 'all_synced'}
                      onChange={() => setDeleteSyncScope('all_synced')}
                      className="mt-0.5 text-rose-700"
                    />
                    <div>
                      <span className="font-bold block">Hapus Semua Data Tiket Hasil Sinkron</span>
                      <span className="text-[11px] text-slate-600">
                        Menghapus seluruh {tickets.length} tiket dari daftar sinkronisasi dan mereset tautan/status sinkron. Riwayat nilai evaluasi QA yang sudah tersimpan tetap aman.
                      </span>
                    </div>
                  </label>
                </div>
              ) : (
                <p className="leading-relaxed">
                  Tindakan ini akan menghapus seluruh <strong>{tickets.length}</strong> data tiket yang telah disinkronkan sebelumnya dan mereset tautan serta status sinkronisasi.
                </p>
              )}

              {sheetConfig.driveFileId && driveTokenActive && (
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-amber-200 bg-amber-50/70 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={alsoDeleteDriveBackup}
                    onChange={(e) => setAlsoDeleteDriveBackup(e.target.checked)}
                    className="mt-0.5 text-rose-700 rounded"
                  />
                  <div>
                    <span className="font-bold text-amber-950 block">
                      Hapus juga file backup di Google Drive
                    </span>
                    <span className="text-[11px] text-amber-800">
                      Menghapus file {sheetConfig.driveFileName || 'senada_cloud_data.json'} dari Google Drive Anda sehingga perangkat lain tidak memuatnya lagi.
                    </span>
                  </div>
                </label>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowDeleteSyncModal(false)}
                  disabled={isDeletingSync}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteSync}
                  disabled={isDeletingSync}
                  className="px-4 py-2 bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {isDeletingSync ? 'Menghapus...' : 'Ya, Hapus Sinkron'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal: Save / Overwrite & Share to Google Drive */}
      {showDriveSaveConfirmModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="bg-blue-800 px-5 py-4 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HardDriveUpload className="w-5 h-5 text-blue-200" />
                <h3 className="text-sm font-bold">Konfirmasi Simpan ke Google Drive</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowDriveSaveConfirmModal(false)}
                disabled={isDriveBusy}
                className="p-1 rounded-lg text-blue-200 hover:text-white hover:bg-blue-700 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-700">
              <p className="leading-relaxed">
                Sistem akan {sheetConfig.driveFileId ? 'memperbarui file' : 'membuat file baru'}{' '}
                <strong className="font-mono text-slate-900">
                  {sheetConfig.driveFileName || 'senada_cloud_data.json'}
                </strong>{' '}
                ke Google Drive Anda dengan rincian data berikut:
              </p>
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Data Tiket:</span>
                  <strong className="text-slate-900">{tickets.length.toLocaleString()} tiket</strong>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Hasil Sampling &amp; Sanggahan:</span>
                  <strong className="text-emerald-700">{evaluations.length.toLocaleString()} evaluasi</strong>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Hasil Kalibrasi Mutu:</span>
                  <strong className="text-indigo-700">{calibrations.length.toLocaleString()} kalibrasi</strong>
                </div>
              </div>
              <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-[11px] text-blue-900 leading-relaxed">
                File tersebut disimpan di Google Drive (bukan Firebase) dengan izin baca (<em>anyone with link can view</em>) agar perangkat, jaringan/IP, dan user SENADA lain dapat langsung memuat data tiket, hasil sampling, serta kalibrasi yang sama.
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowDriveSaveConfirmModal(false)}
                  disabled={isDriveBusy}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleConfirmSaveToDrive}
                  disabled={isDriveBusy}
                  className="px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition cursor-pointer"
                >
                  <HardDriveUpload className="w-3.5 h-3.5" />
                  {isDriveBusy ? 'Menyimpan...' : 'Ya, Simpan ke Google Drive'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal: Delete Backup File from Google Drive */}
      {showDriveDeleteConfirmModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="bg-rose-900 px-5 py-4 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-rose-300" />
                <h3 className="text-sm font-bold">Konfirmasi Hapus File Google Drive</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowDriveDeleteConfirmModal(false)}
                disabled={isDriveBusy}
                className="p-1 rounded-lg text-rose-200 hover:text-white hover:bg-rose-800 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-700">
              <p className="leading-relaxed">
                Tindakan ini akan menghapus file{' '}
                <strong className="font-mono text-slate-900">
                  {sheetConfig.driveFileName || 'senada_cloud_data.json'}
                </strong>{' '}
                dari Google Drive Anda dan memutuskan tautannya dari aplikasi. Data lokal pada perangkat ini tidak ikut terhapus kecuali Anda menekan tombol <strong>Hapus Sinkron</strong>.
              </p>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowDriveDeleteConfirmModal(false)}
                  disabled={isDriveBusy}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteDriveFile}
                  disabled={isDriveBusy}
                  className="px-4 py-2 bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {isDriveBusy ? 'Menghapus...' : 'Ya, Hapus dari Drive'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
