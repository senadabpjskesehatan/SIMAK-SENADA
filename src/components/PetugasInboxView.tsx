import React, { useState, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import {
  formatJakartaTime,
  getSamplingDateMinuteDisplay,
  getSamplingDisplayDateTime,
  getSamplingTimestampMs,
  isRebuttalDeadlinePassedJakarta,
} from '../utils/dateUtils';
import { buildAgentTeamMap, formatTeamLabel, isAgentInTeam } from '../utils/teamUtils';
import { SamplingEvaluation, SanggahanData } from '../types';
import {
  Inbox,
  CheckCircle2,
  AlertCircle,
  Send,
  Clock,
  X,
  Users,
  CheckCheck,
  RotateCcw,
  RefreshCw,
  Award,
  Eye,
  EyeOff,
  ArrowUpDown,
} from 'lucide-react';

const MONTH_NAMES = [
  '',
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

const getEvaluationMonthKey = (item: SamplingEvaluation): string => {
  const displayDt = getSamplingDisplayDateTime(item);
  const dtMatch = displayDt.match(/^(\d{4}-\d{2})/);
  if (dtMatch) return dtMatch[1];
  if (item.tanggalSampling && /^\d{4}-\d{2}/.test(item.tanggalSampling)) {
    return item.tanggalSampling.slice(0, 7);
  }
  return '';
};

const formatMonthLabel = (monthKey: string): string => {
  const [year, month] = monthKey.split('-');
  const monthIdx = parseInt(month, 10);
  const monthName = MONTH_NAMES[monthIdx] || month;
  return `${monthName} ${year}`;
};

type KelulusanFilter = 'all' | 'lulus' | 'tidak_lulus';
type SortOption = 'date_desc' | 'date_asc' | 'score_desc' | 'score_asc';

export const PetugasInboxView: React.FC = () => {
  const {
    evaluations,
    calibrations,
    currentUser,
    indicators,
    users,
    submitPetugasSanggahan,
    resetSamplingEvaluation,
    setActiveTab,
  } = useApp();

  const isPetugas = currentUser?.role === 'petugas';
  const isTeamLeader = currentUser?.role === 'team_leader';

  // Subtabs: 'pending' (perlu ditinjau) | 'rebuttal' (sedang sanggahan) | 'final' (nilai akhir) | 'all'
  const [activeSubTab, setActiveSubTab] = useState<'pending' | 'rebuttal' | 'final' | 'all'>('pending');
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [monthFilter, setMonthFilter] = useState<string>('all');
  const [kelulusanFilter, setKelulusanFilter] = useState<KelulusanFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('date_desc');
  const [searchQuery, setSearchQuery] = useState('');

  // Hide / View state: section visibility & per-item detail expansion (default list-only)
  const [isListVisible, setIsListVisible] = useState<boolean>(true);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // Active item for sanggahan modal
  const [sanggahanTarget, setSanggahanTarget] = useState<SamplingEvaluation | null>(null);
  const [argumenPetugas, setArgumenPetugas] = useState('');
  const [formError, setFormError] = useState('');

  // Active item for reset sampling confirmation modal
  const [resetTarget, setResetTarget] = useState<SamplingEvaluation | null>(null);
  const [isResetting, setIsResetting] = useState<boolean>(false);

  // Toast confirmation
  const [toastInfo, setToastInfo] = useState<{
    type: 'success' | 'error';
    text: string;
    showHistoryLink?: boolean;
  } | null>(null);

  const getDeadlineText = (tanggalSamplingStr: string) => {
    if (!tanggalSamplingStr) return '-';
    const parts = tanggalSamplingStr.split(' ')[0].split('-');
    if (parts.length < 3) return '-';
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10); // 1-12
    let targetYear = year;
    let targetMonth = month + 1;
    if (targetMonth > 12) {
      targetMonth = 1;
      targetYear += 1;
    }
    return `15 ${MONTH_NAMES[targetMonth]} ${targetYear}`;
  };

  const agentTeamMap = useMemo(() => buildAgentTeamMap(users), [users]);
  const teamLabel = formatTeamLabel(currentUser?.team);

  // Filter base evaluations based on role
  const relevantEvaluations = useMemo(() => {
    return evaluations.filter((e) => {
      if (isPetugas && currentUser) {
        return e.ticket.namaPetugas.trim().toLowerCase() === currentUser.name.trim().toLowerCase();
      }
      if (isTeamLeader && currentUser) {
        return isAgentInTeam(e.ticket.namaPetugas, e.petugasTeam, currentUser.team, agentTeamMap);
      }
      return true;
    });
  }, [evaluations, isPetugas, isTeamLeader, currentUser, agentTeamMap]);

  // List of agents in the current scope for filter dropdown
  const scopeAgents = useMemo(() => {
    const set = new Set<string>();
    relevantEvaluations.forEach((e) => {
      if (e.ticket.namaPetugas) set.add(e.ticket.namaPetugas);
    });
    return Array.from(set).sort();
  }, [relevantEvaluations]);

  // List of available sampling months (YYYY-MM), sorted newest first
  const samplingMonthList = useMemo(() => {
    const months = new Set<string>();
    relevantEvaluations.forEach((e) => {
      const m = getEvaluationMonthKey(e);
      if (m) months.add(m);
    });
    return Array.from(months).sort((a, b) => b.localeCompare(a));
  }, [relevantEvaluations]);

  // Subtab counts
  const pendingCount = relevantEvaluations.filter((e) => e.status === 'MENUNGGU_REVIEW_PETUGAS').length;
  const rebuttalCount = relevantEvaluations.filter((e) => e.status === 'PROSES_SANGGAHAN').length;
  const finalCount = relevantEvaluations.filter((e) => e.status === 'KEPUTUSAN_AKHIR' || e.status === 'SELESAI_DITERIMA').length;

  const getSingleScoreInfo = (item: SamplingEvaluation) => {
    const normalizedTicketNo = (item.nomorTiket || item.ticket?.nomorTiket || '').trim().toLowerCase();
    const matchedCal = calibrations.find(
      (c) =>
        c.samplingEvaluationId === item.id ||
        (normalizedTicketNo !== '' &&
          String(c.nomorTiket || '').trim().toLowerCase() === normalizedTicketNo)
    );
    const calibratedScore = item.calibratedBy?.nilaiKalibrasi ?? matchedCal?.nilaiKalibrasi;
    const isCalibrated =
      Boolean(item.isCalibrated) ||
      Boolean(item.calibrationId) ||
      Boolean(item.calibratedBy) ||
      Boolean(matchedCal);

    const deadlineRef = item.rebuttalBaseDate || item.tanggalSampling;
    const deadlinePassed = isRebuttalDeadlinePassedJakarta(deadlineRef);
    const hasRebuttalDecision =
      item.status === 'KEPUTUSAN_AKHIR' || Boolean(item.keputusanAkhir);

    if (isCalibrated && calibratedScore !== undefined) {
      return {
        score: calibratedScore,
        label: 'Nilai Akhir',
        isFinal: true,
        source: 'calibration' as const,
        deadlinePassed,
        deadlineRef,
      };
    }

    if (hasRebuttalDecision) {
      return {
        score: item.keputusanAkhir?.nilaiAkhir ?? item.nilaiFinal,
        label: 'Nilai Akhir',
        isFinal: true,
        source: 'sanggahan' as const,
        deadlinePassed,
        deadlineRef,
      };
    }

    if (deadlinePassed) {
      return {
        score: item.nilaiAwal,
        label: 'Nilai Akhir',
        isFinal: true,
        source: 'qa_deadline_final' as const,
        deadlinePassed: true,
        deadlineRef,
      };
    }

    return {
      score: item.nilaiAwal,
      label: 'Nilai QA',
      isFinal: false,
      source: 'qa' as const,
      deadlinePassed: false,
      deadlineRef,
    };
  };

  // Filtered and sorted displayed items
  const displayedItems = useMemo(() => {
    const filtered = relevantEvaluations.filter((e) => {
      const scoreInfo = getSingleScoreInfo(e);
      if (activeSubTab === 'pending' && e.status !== 'MENUNGGU_REVIEW_PETUGAS') return false;
      if (activeSubTab === 'rebuttal' && e.status !== 'PROSES_SANGGAHAN') return false;
      if (activeSubTab === 'final' && !scoreInfo.isFinal) return false;

      if (agentFilter !== 'all' && e.ticket.namaPetugas !== agentFilter) return false;

      if (monthFilter !== 'all' && getEvaluationMonthKey(e) !== monthFilter) return false;

      if (kelulusanFilter === 'lulus' && scoreInfo.score < 90) return false;
      if (kelulusanFilter === 'tidak_lulus' && scoreInfo.score >= 90) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matches =
          e.nomorTiket.toLowerCase().includes(q) ||
          e.ticket.namaPetugas.toLowerCase().includes(q) ||
          e.ticket.pokokMasalah.toLowerCase().includes(q) ||
          e.ticket.isiKeluhan.toLowerCase().includes(q) ||
          e.ticket.isiJawaban.toLowerCase().includes(q);
        if (!matches) return false;
      }

      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'score_desc') {
        const scoreDiff = (getSingleScoreInfo(b).score ?? 0) - (getSingleScoreInfo(a).score ?? 0);
        if (scoreDiff !== 0) return scoreDiff;
      } else if (sortBy === 'score_asc') {
        const scoreDiff = (getSingleScoreInfo(a).score ?? 0) - (getSingleScoreInfo(b).score ?? 0);
        if (scoreDiff !== 0) return scoreDiff;
      } else if (sortBy === 'date_asc') {
        const dateDiff = getSamplingTimestampMs(a) - getSamplingTimestampMs(b);
        if (dateDiff !== 0) return dateDiff;
        const strDiff = (a.tanggalSampling || '').localeCompare(b.tanggalSampling || '');
        if (strDiff !== 0) return strDiff;
        return (a.id || '').localeCompare(b.id || '');
      }

      // Default or tie-breaker: newest sampling date first
      const dateDiffDesc = getSamplingTimestampMs(b) - getSamplingTimestampMs(a);
      if (dateDiffDesc !== 0) return dateDiffDesc;
      const strDiffDesc = (b.tanggalSampling || '').localeCompare(a.tanggalSampling || '');
      if (strDiffDesc !== 0) return strDiffDesc;
      return (b.id || '').localeCompare(a.id || '');
    });
  }, [
    relevantEvaluations,
    calibrations,
    activeSubTab,
    agentFilter,
    monthFilter,
    kelulusanFilter,
    sortBy,
    searchQuery,
  ]);

  const hasExpandedItems = useMemo(
    () => displayedItems.some((item) => Boolean(expandedIds[item.id])),
    [displayedItems, expandedIds]
  );

  const hasActiveFilters =
    agentFilter !== 'all' ||
    monthFilter !== 'all' ||
    kelulusanFilter !== 'all' ||
    searchQuery.trim() !== '' ||
    sortBy !== 'date_desc';

  const handleResetFilters = () => {
    setAgentFilter('all');
    setMonthFilter('all');
    setKelulusanFilter('all');
    setSortBy('date_desc');
    setSearchQuery('');
  };

  const toggleItemExpand = (id: string) => {
    setExpandedIds((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const collapseAllDetails = () => {
    setExpandedIds({});
  };

  const handleOpenSanggahanModal = (item: SamplingEvaluation) => {
    const deadlineRef = item.rebuttalBaseDate || item.tanggalSampling;
    if (isRebuttalDeadlinePassedJakarta(deadlineRef)) {
      setToastInfo({
        type: 'error',
        text: `Batas waktu pengajuan sanggahan resmi (maksimal tanggal 15 bulan berikutnya: ${getDeadlineText(deadlineRef)}) telah berakhir.`,
      });
      setTimeout(() => setToastInfo(null), 6000);
      return;
    }
    setSanggahanTarget(item);
    setArgumenPetugas('');
    setFormError('');
  };

  const handleSubmitSanggahan = (e: React.FormEvent) => {
    e.preventDefault();
    if (!sanggahanTarget) return;

    const deadlineRef = sanggahanTarget.rebuttalBaseDate || sanggahanTarget.tanggalSampling;
    if (isRebuttalDeadlinePassedJakarta(deadlineRef)) {
      setFormError('Batas waktu sanggahan resmi telah terlewati.');
      return;
    }

    if (!argumenPetugas.trim() || argumenPetugas.length < 10) {
      setFormError('Mohon isi penjelasan sanggahan secara lengkap (minimal 10 karakter).');
      return;
    }

    const payload: SanggahanData = {
      tanggalSanggah: formatJakartaTime(new Date()),
      alasanSanggahan: 'Sanggahan Penilaian Mutu Tiket',
      argumenPetugas: argumenPetugas.trim(),
      petugasName: currentUser?.name || 'Petugas',
    };

    submitPetugasSanggahan(sanggahanTarget.id, payload);
    const targetNo = sanggahanTarget.nomorTiket;
    const targetQA = sanggahanTarget.qaName;
    setSanggahanTarget(null);

    setToastInfo({
      type: 'success',
      text: `Sanggahan tiket ${targetNo} berhasil diajukan dan diteruskan ke QA Penilai (${targetQA}).`,
      showHistoryLink: true,
    });
    setTimeout(() => setToastInfo(null), 6000);
    setActiveSubTab('rebuttal');
  };

  const handleConfirmReset = async () => {
    if (!resetTarget || isResetting) return;
    setIsResetting(true);
    try {
      const result = await resetSamplingEvaluation(resetTarget.id);
      setResetTarget(null);
      setToastInfo({
        type: result.success ? 'success' : 'error',
        text: result.message,
        showHistoryLink: false,
      });
      setTimeout(() => setToastInfo(null), 6000);
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      {toastInfo && (
        <div
          className={`p-4 rounded-xl border shadow-sm flex items-center justify-between gap-3 animate-in fade-in ${
            toastInfo.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : 'bg-teal-50 border-teal-200 text-teal-900'
          }`}
        >
          <div className="flex items-center gap-3">
            {toastInfo.type === 'error' ? (
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
            ) : (
              <CheckCircle2 className="w-5 h-5 text-teal-600 shrink-0" />
            )}
            <p className="text-xs font-semibold">{toastInfo.text}</p>
          </div>
          {toastInfo.showHistoryLink ? (
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className="text-xs text-teal-700 hover:text-teal-800 font-bold underline shrink-0"
            >
              Lihat di History & Nilai Akhir
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setToastInfo(null)}
              className="p-1 rounded hover:bg-black/5 shrink-0"
              aria-label="Tutup notifikasi"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {/* Header Banner */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className={`p-2.5 rounded-xl ${isTeamLeader ? 'bg-amber-50 text-amber-700 border border-amber-200' : 'bg-blue-50 text-blue-700 border border-blue-200'}`}>
              {isTeamLeader ? <Users className="w-6 h-6" /> : <Inbox className="w-6 h-6" />}
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold text-slate-900">
                  {isTeamLeader
                    ? `Inbox Pengawasan Sampling Tim: ${teamLabel || 'Belum Ditetapkan'}`
                    : `Inbox Hasil Sampling Petugas (${currentUser?.name || 'Petugas'})`}
                </h1>
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${isTeamLeader ? 'bg-amber-100 text-amber-800 border border-amber-200' : 'bg-blue-100 text-blue-800 border border-blue-200'}`}>
                  {isTeamLeader ? `Team Leader · ${teamLabel || 'Belum Ada Tim'}` : `Petugas · ${teamLabel || 'TIM'}`}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {isTeamLeader
                  ? teamLabel
                    ? `Memantau hasil sampling mutu jawaban petugas kelompok ${teamLabel}, status sanggahan ke QA, dan nilai akhir.`
                    : 'Akun Team Leader Anda belum ditetapkan ke kelompok TIM oleh Admin. Data petugas belum dapat ditampilkan.'
                  : 'Hasil penilaian mutu sampling dari Quality Assurance. Jika tidak disanggah hingga tanggal 15 bulan berikutnya, nilai otomatis menjadi nilai akhir.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isTeamLeader && (
              <span className="text-xs font-bold px-3 py-1.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5" />
                Anggota Tim: {scopeAgents.length} Petugas
              </span>
            )}
            <button
              type="button"
              onClick={() => setIsListVisible((prev) => !prev)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition flex items-center gap-1.5 ${
                isListVisible
                  ? 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'
                  : 'bg-blue-700 hover:bg-blue-800 text-white border-blue-700 shadow-xs'
              }`}
            >
              {isListVisible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              {isListVisible ? 'Hide Daftar' : `View Daftar (${displayedItems.length})`}
            </button>
          </div>
        </div>

        {/* Subtabs & Filter Bar */}
        <div className="pt-3 border-t border-slate-100 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setActiveSubTab('pending')}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                  activeSubTab === 'pending'
                    ? 'bg-blue-700 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                Perlu Ditinjau
                <span className={`ml-1 text-[10px] px-1.5 py-0.2 rounded-full ${activeSubTab === 'pending' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700 font-bold'}`}>
                  {pendingCount}
                </span>
              </button>

              <button
                onClick={() => setActiveSubTab('rebuttal')}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                  activeSubTab === 'rebuttal'
                    ? 'bg-amber-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Sedang Sanggahan ke QA
                <span className={`ml-1 text-[10px] px-1.5 py-0.2 rounded-full ${activeSubTab === 'rebuttal' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700 font-bold'}`}>
                  {rebuttalCount}
                </span>
              </button>

              <button
                onClick={() => setActiveSubTab('final')}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                  activeSubTab === 'final'
                    ? 'bg-emerald-700 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Award className="w-3.5 h-3.5" />
                Nilai Akhir Masuk
                <span className={`ml-1 text-[10px] px-1.5 py-0.2 rounded-full ${activeSubTab === 'final' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700 font-bold'}`}>
                  {finalCount}
                </span>
              </button>

              <button
                onClick={() => setActiveSubTab('all')}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                  activeSubTab === 'all'
                    ? 'bg-slate-800 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Semua ({relevantEvaluations.length})
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span>
                Menampilkan <strong className="text-slate-800">{displayedItems.length}</strong> tiket
              </span>
              {hasExpandedItems && isListVisible && (
                <button
                  type="button"
                  onClick={collapseAllDetails}
                  className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition"
                >
                  Tutup Semua Detail
                </button>
              )}
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="px-2.5 py-1 rounded-md bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-semibold transition"
                >
                  Reset Filter
                </button>
              )}
            </div>
          </div>

          {/* Filter & Sort Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari no tiket / keluhan..."
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500 w-full sm:w-52"
            />

            {isTeamLeader && scopeAgents.length > 0 && (
              <select
                value={agentFilter}
                onChange={(e) => setAgentFilter(e.target.value)}
                className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-amber-500"
              >
                <option value="all">Semua Anggota Tim</option>
                {scopeAgents.map((ag, idx) => (
                  <option key={`petugas-scope-ag-${ag}-${idx}`} value={ag}>
                    {ag}
                  </option>
                ))}
              </select>
            )}

            {/* Filter Bulan Sampling */}
            <select
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              aria-label="Filter Bulan Sampling"
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="all">Semua Bulan Sampling</option>
              {samplingMonthList.map((m, idx) => (
                <option key={`inbox-month-${m}-${idx}`} value={m}>
                  {formatMonthLabel(m)}
                </option>
              ))}
            </select>

            {/* Filter Lulus / Tidak Lulus */}
            <select
              value={kelulusanFilter}
              onChange={(e) => setKelulusanFilter(e.target.value as KelulusanFilter)}
              aria-label="Filter Kelulusan"
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="all">Semua Predikat (Lulus &amp; Tidak Lulus)</option>
              <option value="lulus">Lulus (≥ 90)</option>
              <option value="tidak_lulus">Tidak Lulus (&lt; 90)</option>
            </select>

            {/* Sort Nilai & Tanggal Sampling */}
            <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                aria-label="Urutkan berdasarkan Nilai atau Tanggal Sampling"
                className="text-xs bg-transparent font-medium text-slate-700 focus:outline-none"
              >
                <option value="date_desc">Tanggal Sampling: Terbaru</option>
                <option value="date_asc">Tanggal Sampling: Terlama</option>
                <option value="score_desc">Nilai: Tertinggi</option>
                <option value="score_asc">Nilai: Terendah</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* List of Items (Hideable & List-Only by default with per-item View / Hide) */}
      {!isListVisible ? (
        <div className="bg-white rounded-xl border border-slate-200 px-5 py-4 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-slate-600">
            <EyeOff className="w-4 h-4 text-slate-400 shrink-0" />
            <span>
              Daftar tiket hasil sampling sedang disembunyikan (<strong>{displayedItems.length}</strong> tiket tersedia).
            </span>
          </div>
          <button
            type="button"
            onClick={() => setIsListVisible(true)}
            className="px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold transition flex items-center gap-1.5 self-start sm:self-auto"
          >
            <Eye className="w-3.5 h-3.5" />
            View Daftar Tiket
          </button>
        </div>
      ) : displayedItems.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center shadow-2xs space-y-3">
          <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-slate-800">
            Tidak Ada Data pada Kategori Ini
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {hasActiveFilters
              ? 'Tidak ada tiket yang sesuai dengan filter pencarian, bulan sampling, atau status kelulusan saat ini.'
              : activeSubTab === 'pending'
              ? 'Tidak ada tiket hasil sampling QA yang menunggu peninjauan saat ini.'
              : activeSubTab === 'rebuttal'
              ? 'Tidak ada tiket yang sedang dalam proses sanggahan ke QA.'
              : 'Belum ada data tiket dengan filter yang dipilih.'}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {displayedItems.map((item, idx) => {
            const isPending = item.status === 'MENUNGGU_REVIEW_PETUGAS';
            const isRebuttal = item.status === 'PROSES_SANGGAHAN';
            const scoreInfo = getSingleScoreInfo(item);
            const { deadlinePassed, deadlineRef } = scoreInfo;
            const deadlineStr = getDeadlineText(deadlineRef);
            const isExpanded = Boolean(expandedIds[item.id]);
            const samplingDateTimeJakarta = getSamplingDateMinuteDisplay(item);
            const samplingDisplayDate = /^\d{4}-\d{2}-\d{2}/.test(samplingDateTimeJakarta)
              ? samplingDateTimeJakarta.slice(0, 10)
              : samplingDateTimeJakarta;

            const showResetButton = scoreInfo.source === 'qa' || scoreInfo.source === 'qa_deadline_final';
            const isResetDisabled = scoreInfo.source !== 'qa';
            const resetDisabledReason = 'Masa sanggah tiket telah selesai sehingga nilai sudah menjadi Nilai Akhir dan tidak dapat direset';

            return (
              <div
                key={`petugas-inbox-${item.id}-${idx}`}
                className={`bg-white rounded-xl border shadow-2xs px-4 py-3.5 sm:px-5 transition ${
                  isPending
                    ? 'border-blue-200 hover:border-blue-300'
                    : isRebuttal
                    ? 'border-amber-200 hover:border-amber-300 bg-amber-50/15'
                    : 'border-emerald-200 hover:border-emerald-300'
                }`}
              >
                {/* Compact List Row */}
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
                    <span className="inline-flex items-center justify-center px-2 py-0.5 rounded bg-slate-700 text-white text-[11px] font-bold tabular-nums">
                      #{idx + 1}
                    </span>
                    <span className="font-mono text-xs font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded border border-slate-200">
                      {item.nomorTiket}
                    </span>
                    <span
                      className="text-xs text-slate-500 flex items-center gap-1 whitespace-nowrap"
                      title="Tanggal Sampling (GMT+7 / Jakarta)"
                    >
                      <Clock className="w-3 h-3 shrink-0" /> {samplingDisplayDate}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="text-xs text-slate-700 font-semibold">
                      Petugas: <strong>{item.ticket.namaPetugas}</strong>
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200">
                      {item.petugasTeam || 'TIM'}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="text-xs text-slate-500">
                      Asesor QA: <strong className="text-slate-800">{item.qaName}</strong>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2.5 shrink-0">
                    {/* Status Badge */}
                    {isPending && (
                      <span className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-blue-100 text-blue-800 border border-blue-200 flex items-center gap-1">
                        <Clock className="w-3 h-3" /> Menunggu Sanggahan (Batas: {deadlineStr})
                      </span>
                    )}
                    {isRebuttal && (
                      <span className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200 flex items-center gap-1">
                        <RotateCcw className="w-3 h-3" /> Sedang Diproses QA ({item.qaName})
                      </span>
                    )}
                    {item.status === 'SELESAI_DITERIMA' && (
                      <span className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center gap-1">
                        <CheckCheck className="w-3 h-3" /> Tanpa Sanggahan (Otomatis Final)
                      </span>
                    )}
                    {item.status === 'KEPUTUSAN_AKHIR' && (
                      <span className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-teal-100 text-teal-800 border border-teal-200 flex items-center gap-1">
                        <Award className="w-3 h-3" /> Keputusan Akhir QA Resmi
                      </span>
                    )}

                    {/* Score + Predikat (Single Value Priority: QA -> Sanggahan / Kalibrasi / QA setelah batas sanggah) */}
                    <div className="flex items-center gap-2 pl-2.5 border-l border-slate-200">
                      <div className="text-right">
                        <span className="text-[10px] uppercase font-semibold text-slate-400 block leading-none">
                          {scoreInfo.label}
                        </span>
                        <span className={`text-base font-extrabold ${scoreInfo.isFinal ? 'text-emerald-700' : 'text-blue-700'}`}>
                          {scoreInfo.score}
                        </span>
                      </div>
                      <span
                        className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded border ${
                          scoreInfo.score >= 90
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                        }`}
                      >
                        {scoreInfo.score >= 90 ? 'Lulus' : 'Tidak Lulus'}
                      </span>
                    </div>

                    {/* Hide / View Item Detail Button */}
                    <button
                      type="button"
                      onClick={() => toggleItemExpand(item.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition flex items-center gap-1.5 ${
                        isExpanded
                          ? 'bg-slate-800 hover:bg-slate-900 text-white border-slate-800'
                          : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                      }`}
                    >
                      {isExpanded ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      {isExpanded ? 'Hide' : 'View'}
                    </button>

                    {/* Reset Sampling Result Button (visible only for QA assessment score; hidden for sanggahan & calibration scores) */}
                    {showResetButton && (
                      <button
                        type="button"
                        disabled={isResetDisabled}
                        onClick={() => {
                          if (!isResetDisabled) setResetTarget(item);
                        }}
                        title={isResetDisabled ? resetDisabledReason : 'Reset hasil sampling tiket ini'}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition flex items-center gap-1.5 ${
                          isResetDisabled
                            ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed opacity-70'
                            : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200'
                        }`}
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Reset
                      </button>
                    )}
                  </div>
                </div>

                {/* Expandable Detail Content */}
                {isExpanded && (
                  <div className="mt-4 pt-4 border-t border-slate-100 space-y-4">
                    {/* Keluhan & Jawaban */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      <div className="bg-slate-50 p-3.5 rounded-lg border border-slate-200">
                        <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
                          <span>KELUHAN / PERTANYAAN PESERTA</span>
                          <span className="text-amber-600">
                            Rating:{' '}
                            {item.ticket.rating !== null &&
                            item.ticket.rating !== undefined &&
                            Number(item.ticket.rating) >= 1 &&
                            Number(item.ticket.rating) <= 5
                              ? `${item.ticket.rating} ★`
                              : '-'}
                          </span>
                        </div>
                        <p className="text-slate-800 leading-relaxed whitespace-pre-wrap">
                          {item.ticket.isiKeluhan}
                        </p>
                        <div className="mt-2 pt-2 border-t border-slate-200/60 text-[10px] text-slate-500">
                          Kategori: {item.ticket.kategori} · Pokok: {item.ticket.pokokMasalah} · Topik: {item.ticket.topikMasalah}
                        </div>
                      </div>

                      <div className="bg-teal-50/40 p-3.5 rounded-lg border border-teal-200">
                        <div className="text-[11px] font-bold text-teal-800 mb-1">
                          JAWABAN YANG DIBERIKAN PETUGAS ({item.ticket.namaPetugas})
                        </div>
                        <p className="text-slate-900 leading-relaxed whitespace-pre-wrap">
                          {item.ticket.isiJawaban}
                        </p>
                      </div>
                    </div>

                    {/* Scores Breakdown */}
                    <div className="bg-slate-50/80 rounded-lg p-3.5 border border-slate-200">
                      <div className="text-xs font-bold text-slate-700 mb-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                        <span>Penilaian per Indikator Mutu (Asesor QA: {item.qaName} · Tgl: {item.tanggalSampling})</span>
                        <span className="text-[11px] text-slate-500">
                          Catatan Awal QA: <em className="text-slate-700">"{item.catatanAwalQA}"</em>
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {item.scores.map((s, sIdx) => {
                          const ind = indicators.find((i) => i.id === s.indicatorId);
                          return (
                            <div key={`petugas-score-${item.id}-${s.indicatorId}-${sIdx}`} className="bg-white p-2.5 rounded-md border border-slate-200 text-xs">
                              <div className="flex items-center justify-between font-semibold text-slate-800">
                                <span className="truncate pr-2">{ind?.nama || s.indicatorId}</span>
                                <span className="font-bold text-blue-700 shrink-0">{s.score}</span>
                              </div>
                              {s.notes && (
                                <p className="text-[10px] text-slate-500 mt-1 italic">
                                  "{s.notes}"
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* SANGGAHAN BOX */}
                    {item.sanggahan && (
                      <div className="bg-amber-50/60 border border-amber-200 rounded-lg p-3.5 text-xs space-y-2">
                        <div className="flex items-center justify-between text-amber-900 font-bold">
                          <span className="flex items-center gap-1.5">
                            <RotateCcw className="w-3.5 h-3.5 text-amber-700" />
                            Sanggahan Diajukan oleh Petugas ({item.sanggahan.petugasName})
                          </span>
                          <span className="text-[11px] text-amber-700 font-normal">
                            {item.sanggahan.tanggalSanggah}
                          </span>
                        </div>
                        <div className="text-slate-800 bg-white p-2.5 rounded border border-amber-100">
                          <div className="text-[11px] font-semibold text-amber-800 mb-1">
                            {item.sanggahan.alasanSanggahan}
                          </div>
                          <p className="leading-relaxed whitespace-pre-wrap">{item.sanggahan.argumenPetugas}</p>
                        </div>
                      </div>
                    )}

                    {/* KEPUTUSAN AKHIR QA BOX */}
                    {item.keputusanAkhir && (
                      <div className="bg-emerald-50/70 border border-emerald-300 rounded-lg p-3.5 text-xs space-y-2">
                        <div className="flex items-center justify-between text-emerald-950 font-bold">
                          <span className="flex items-center gap-1.5">
                            <Award className="w-4 h-4 text-emerald-700" />
                            Keputusan Akhir Resmi Asesor QA ({item.keputusanAkhir.qaName})
                          </span>
                          <span className="text-[11px] text-emerald-700 font-normal">
                            {item.keputusanAkhir.tanggalKeputusan}
                          </span>
                        </div>
                        <div className="bg-white p-3 rounded border border-emerald-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2 mb-1">
                              <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                item.keputusanAkhir.statusPutusan === 'DITERIMA_PENUH'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : item.keputusanAkhir.statusPutusan === 'DITERIMA_SEBAGIAN'
                                  ? 'bg-blue-100 text-blue-800'
                                  : 'bg-rose-100 text-rose-800'
                              }`}>
                                PUTUSAN: {item.keputusanAkhir.statusPutusan.replace('_', ' ')}
                              </span>
                            </div>
                            <p className="text-slate-800 leading-relaxed italic">
                              "{item.keputusanAkhir.catatanPutusanQA}"
                            </p>
                          </div>

                          <div className="text-right shrink-0 bg-emerald-50 px-3 py-1.5 rounded-lg border border-emerald-200">
                            <span className="text-[10px] text-emerald-800 font-bold uppercase block">
                              Nilai Akhir Masuk
                            </span>
                            <span className="text-xl font-extrabold text-emerald-700">
                              {item.keputusanAkhir.nilaiAkhir}
                            </span>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Actions Footer: Only "Ajukan Sanggahan Resmi" button if pending and deadline not passed */}
                    {isPending && isPetugas && (
                      <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3">
                        <span className="text-xs text-slate-500">
                          {deadlinePassed ? (
                            <strong className="text-rose-600">Batas waktu sanggahan resmi telah terlewati (maksimal {deadlineStr}). Nilai awal otomatis menjadi nilai akhir.</strong>
                          ) : (
                            <span>Batas waktu pengajuan sanggahan resmi: <strong>{deadlineStr}</strong> (Maksimal tanggal 15 bulan berikutnya).</span>
                          )}
                        </span>

                        {!deadlinePassed && (
                          <div className="flex items-center gap-2 w-full sm:w-auto">
                            <button
                              onClick={() => handleOpenSanggahanModal(item)}
                              className="w-full sm:w-auto px-4 py-2 border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-xs"
                            >
                              <RotateCcw className="w-3.5 h-3.5 text-amber-700" />
                              Ajukan Sanggahan Resmi
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Team Leader view notice */}
                    {isPending && isTeamLeader && (
                      <div className="pt-2 border-t border-slate-100 text-xs text-amber-700 flex items-center justify-between">
                        <span>
                          Menunggu sanggahan dari petugas ({item.ticket.namaPetugas}). Batas sanggahan: <strong>{deadlineStr}</strong>.
                        </span>
                        <span className="text-[11px] font-semibold text-slate-500">
                          Team Leader Monitoring
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* SANGGAHAN MODAL */}
      {sanggahanTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full border border-slate-200 overflow-hidden my-6">
            <div className="bg-gradient-to-r from-amber-600 to-amber-700 px-6 py-4 text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center">
                  <RotateCcw className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm">
                    Form Pengajuan Sanggahan Resmi
                  </h3>
                  <p className="text-xs text-amber-100">
                    Nomor Tiket: <strong className="font-mono">{sanggahanTarget.nomorTiket}</strong> · Asesor QA: <strong>{sanggahanTarget.qaName}</strong>
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSanggahanTarget(null)}
                className="text-white/80 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitSanggahan} className="p-6 space-y-4 text-xs">
              <div className="bg-amber-50 p-3 rounded-xl border border-amber-200 text-amber-900">
                <p className="font-medium">
                  Sanggahan resmi hanya dapat diajukan maksimal pada tanggal <strong>15 bulan berikutnya</strong> setelah tanggal sampling. Sanggahan akan dikirimkan kembali ke Asesor QA ({sanggahanTarget.qaName}).
                </p>
              </div>

              {formError && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 font-semibold flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              {/* Penjelasan : free text yang dapat diisi oleh petugas layanan. wajib diisi */}
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Penjelasan / Argumentasi Sanggahan *
                </label>
                <textarea
                  rows={5}
                  required
                  value={argumenPetugas}
                  onChange={(e) => setArgumenPetugas(e.target.value)}
                  placeholder="Masukkan penjelasan dan argumentasi sanggahan Anda secara komprehensif terkait penilaian mutu tiket ini, serta sertakan fakta atau rujukan ketentuan/SOP yang relevan..."
                  className="w-full p-3 rounded-lg border border-slate-300 focus:ring-2 focus:ring-amber-500 bg-white text-xs leading-relaxed"
                />
              </div>

              {/* 3.c & 3.d. Button batal & Kirim sanggahan */}
              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSanggahanTarget(null)}
                  className="px-4 py-2 border border-slate-300 rounded-lg text-slate-700 font-semibold hover:bg-slate-50 transition"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg shadow-xs flex items-center gap-2 transition"
                >
                  <Send className="w-3.5 h-3.5" />
                  Kirim Sanggahan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RESET SAMPLING CONFIRMATION MODAL */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full border border-slate-200 overflow-hidden">
            <div className="bg-gradient-to-r from-rose-600 to-rose-700 px-5 py-4 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-white/15 flex items-center justify-center">
                  <RefreshCw className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-bold text-sm">Konfirmasi Reset Hasil Sampling</h3>
                  <p className="text-[11px] text-rose-100 font-mono">{resetTarget.nomorTiket}</p>
                </div>
              </div>
              <button
                type="button"
                disabled={isResetting}
                onClick={() => setResetTarget(null)}
                className="text-white/80 hover:text-white p-1 rounded-lg disabled:opacity-50"
                aria-label="Tutup modal reset"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-700">
              <div className="bg-rose-50 border border-rose-200 rounded-xl p-3.5 text-rose-900 space-y-1.5">
                <p className="font-bold flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  Hasil sampling tiket akan dihapus permanen
                </p>
                <p className="leading-relaxed">
                  Tiket <strong className="font-mono">{resetTarget.nomorTiket}</strong> milik{' '}
                  <strong>{resetTarget.ticket.namaPetugas}</strong> (nilai saat ini{' '}
                  <strong>{getSingleScoreInfo(resetTarget).score}</strong>) akan dikembalikan ke status{' '}
                  <strong>belum disampling</strong> dan perubahan ini berlaku untuk seluruh user.
                </p>
              </div>

              <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={isResetting}
                  onClick={() => setResetTarget(null)}
                  className="px-4 py-2 border border-slate-300 rounded-lg text-slate-700 font-semibold hover:bg-slate-50 transition disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isResetting}
                  onClick={handleConfirmReset}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg shadow-xs flex items-center gap-1.5 transition disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isResetting ? 'animate-spin' : ''}`} />
                  {isResetting ? 'Mereset...' : 'Ya, Reset Hasil Sampling'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
