import React, { useState, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { SamplingEvaluation, KeputusanAkhirData, IndicatorScore, Indicator } from '../types';
import { DEFAULT_NILAI_OPTIONS, getOptionPercentage } from '../data/mockData';
import { getResetSamplingEligibility } from '../utils/resetUtils';
import { ResetSamplingModal } from './ResetSamplingModal';
import {
  Bell,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  AlertCircle,
  Scale,
  Send,
  MessageSquare,
  FileCheck,
  ShieldCheck,
  Clock,
  User,
  Sliders,
  X,
  Sparkles,
  RotateCcw,
  RefreshCw,
  Users,
  Award,
  Lock,
} from 'lucide-react';

export const QaRebuttalInboxView: React.FC = () => {
  const {
    evaluations,
    calibrations,
    indicators,
    totalIndicatorWeight,
    currentUser,
    submitQaKeputusanAkhir,
    resetSamplingEvaluation,
    setActiveTab,
  } = useApp();

  // All pending rebuttals
  const pendingRebuttals = useMemo(() => {
    return evaluations.filter((e) => e.status === 'PROSES_SANGGAHAN');
  }, [evaluations]);

  const isOriginalQaAssessor = (item: SamplingEvaluation): boolean => {
    if (!currentUser) return false;
    const matchById = Boolean(item.qaId && currentUser.id && item.qaId === currentUser.id);
    const matchByName = Boolean(
      item.qaName &&
        currentUser.name &&
        item.qaName.trim().toLowerCase() === currentUser.name.trim().toLowerCase()
    );
    return matchById || matchByName;
  };

  // Rebuttals targeted to the currently logged in QA
  const myRebuttals = useMemo(() => {
    return pendingRebuttals.filter((e) => isOriginalQaAssessor(e));
  }, [pendingRebuttals, currentUser]);

  // QA Filter: 'mine' (Sanggahan untuk Saya) vs 'all' (Semua Sanggahan)
  const [qaScope, setQaScope] = useState<'mine' | 'all'>('mine');

  const displayedRebuttals = useMemo(() => {
    if (qaScope === 'mine') {
      return myRebuttals;
    }
    return pendingRebuttals;
  }, [qaScope, myRebuttals, pendingRebuttals]);

  // Active item being reviewed
  const [activeItem, setActiveItem] = useState<SamplingEvaluation | null>(null);
  const [decisionType, setDecisionType] = useState<'DITERIMA_PENUH' | 'DITERIMA_SEBAGIAN' | 'DITOLAK'>('DITERIMA_SEBAGIAN');
  const [adjustedScores, setAdjustedScores] = useState<Record<string, number>>({});
  const [selectedNilaiMap, setSelectedNilaiMap] = useState<Record<string, string>>({});
  const [catatanPutusan, setCatatanPutusan] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [toastSuccess, setToastSuccess] = useState<string | null>(null);
  const [toastError, setToastError] = useState<string | null>(null);
  const [resetTarget, setResetTarget] = useState<SamplingEvaluation | null>(null);
  const [isResetting, setIsResetting] = useState(false);

  const handleConfirmReset = async () => {
    if (!resetTarget || isResetting) return;
    setIsResetting(true);
    try {
      const res = await resetSamplingEvaluation(resetTarget.id);
      setResetTarget(null);
      if (res.success) {
        setToastError(null);
        setToastSuccess(res.message);
        setTimeout(() => setToastSuccess(null), 6000);
      } else {
        setToastError(res.message);
        setTimeout(() => setToastError(null), 6000);
      }
    } finally {
      setIsResetting(false);
    }
  };

  const getEnabledOptions = (ind: Indicator) => {
    return ind.pilihanNilai && ind.pilihanNilai.length > 0
      ? ind.pilihanNilai.filter((p) => p.enabled)
      : DEFAULT_NILAI_OPTIONS.filter((p) => p.enabled);
  };

  const resolveOptionFromScore = (ind: Indicator, existing?: IndicatorScore) => {
    const pilihan = getEnabledOptions(ind);
    if (existing?.selectedNilai) {
      const exactNilai = pilihan.find((p) => p.nilai === existing.selectedNilai);
      if (exactNilai) return exactNilai;
    }
    if (existing) {
      const numericFirst = [...pilihan].sort((a, b) => {
        if (a.nilai === 'N/A' && b.nilai !== 'N/A') return 1;
        if (a.nilai !== 'N/A' && b.nilai === 'N/A') return -1;
        return 0;
      });
      const exactPct = numericFirst.find((p) => getOptionPercentage(p) === existing.score);
      if (exactPct) return exactPct;

      const candidates = numericFirst.filter((p) => p.nilai !== 'N/A');
      const pool = candidates.length > 0 ? candidates : pilihan;
      if (pool.length > 0) {
        return pool.reduce((best, curr) => {
          const diffBest = Math.abs(getOptionPercentage(best) - existing.score);
          const diffCurr = Math.abs(getOptionPercentage(curr) - existing.score);
          return diffCurr < diffBest ? curr : best;
        }, pool[0]);
      }
    }
    return pilihan[pilihan.length - 1] || pilihan[0] || DEFAULT_NILAI_OPTIONS[4];
  };

  const buildInitialStateFromItem = (item: SamplingEvaluation) => {
    const scoresMap: Record<string, number> = {};
    const nilaiMap: Record<string, string> = {};

    indicators.forEach((ind) => {
      const existing = item.scores.find((s) => s.indicatorId === ind.id);
      const matchedOpt = resolveOptionFromScore(ind, existing);
      nilaiMap[ind.id] = matchedOpt.nilai;
      scoresMap[ind.id] = existing ? existing.score : getOptionPercentage(matchedOpt);
    });

    return { scoresMap, nilaiMap };
  };

  const handleOpenReview = (item: SamplingEvaluation) => {
    if (!isOriginalQaAssessor(item)) {
      return;
    }
    setActiveItem(item);
    setDecisionType('DITERIMA_SEBAGIAN');
    setCatatanPutusan('');
    setErrorMessage('');

    const { scoresMap, nilaiMap } = buildInitialStateFromItem(item);
    setAdjustedScores(scoresMap);
    setSelectedNilaiMap(nilaiMap);
  };

  // Calculate live revised score
  const calculatedRevisedTotal = (scoresRecord: Record<string, number>) => {
    if (indicators.length === 0) return 0;
    const totalBobot = indicators.reduce((acc, i) => acc + (Number(i.bobot) || 0), 0) || 100;
    const weightedSum = indicators.reduce((acc, ind) => {
      const score = scoresRecord[ind.id] ?? 100;
      return acc + (score * (ind.bobot || 0));
    }, 0);
    return Math.round((weightedSum / totalBobot) * 10) / 10;
  };

  const handleDecisionTypeChange = (type: 'DITERIMA_PENUH' | 'DITERIMA_SEBAGIAN' | 'DITOLAK') => {
    setDecisionType(type);
    if (!activeItem) return;

    if (type === 'DITOLAK') {
      const { scoresMap, nilaiMap } = buildInitialStateFromItem(activeItem);
      setAdjustedScores(scoresMap);
      setSelectedNilaiMap(nilaiMap);
      setCatatanPutusan(`Sanggahan ditolak. Argumentasi belum memenuhi klausul standar pelayanan mutu BPJS Kesehatan. Nilai awal ${activeItem.nilaiAwal} dipertahankan.`);
    } else if (type === 'DITERIMA_PENUH') {
      const boostedScores: Record<string, number> = {};
      const boostedNilai: Record<string, string> = {};

      indicators.forEach((ind) => {
        const pilihan = getEnabledOptions(ind);
        const existing = activeItem.scores.find((s) => s.indicatorId === ind.id);
        const naOption = pilihan.find((p) => p.nilai === 'N/A');

        if (existing?.selectedNilai === 'N/A' && naOption) {
          boostedNilai[ind.id] = naOption.nilai;
          boostedScores[ind.id] = getOptionPercentage(naOption);
          return;
        }

        const nonNaOptions = pilihan.filter((p) => p.nilai !== 'N/A');
        const pool = nonNaOptions.length > 0 ? nonNaOptions : pilihan;
        const bestOpt = pool.reduce((best, curr) => {
          const pctCurr = getOptionPercentage(curr);
          const pctBest = getOptionPercentage(best);
          return pctCurr >= pctBest ? curr : best;
        }, pool[0] || DEFAULT_NILAI_OPTIONS[4]);

        boostedNilai[ind.id] = bestOpt.nilai;
        boostedScores[ind.id] = getOptionPercentage(bestOpt);
      });

      setSelectedNilaiMap(boostedNilai);
      setAdjustedScores(boostedScores);
      setCatatanPutusan(`Sanggahan diterima penuh setelah mempertimbangkan bukti regulasi dan dasar SOP yang dilampirkan oleh petugas ${activeItem.ticket.namaPetugas}.`);
    } else {
      const { scoresMap, nilaiMap } = buildInitialStateFromItem(activeItem);
      setAdjustedScores(scoresMap);
      setSelectedNilaiMap(nilaiMap);
      setCatatanPutusan(`Sanggahan diterima sebagian. Penyesuaian nilai dilakukan pada indikator terkait pemahaman regulasi dan kelengkapan tindak lanjut.`);
    }
  };

  const handleSubmitDecision = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeItem) return;

    if (!isOriginalQaAssessor(activeItem)) {
      setErrorMessage(`Hanya asesor QA pemberi nilai awal (${activeItem.qaName}) yang dapat menetapkan nilai akhir sanggahan ini.`);
      return;
    }

    if (!catatanPutusan.trim() || catatanPutusan.length < 15) {
      setErrorMessage('Mohon berikan catatan pertimbangan putusan akhir QA secara jelas (minimal 15 karakter).');
      return;
    }

    const finalScores: IndicatorScore[] =
      decisionType === 'DITOLAK'
        ? activeItem.scores.map((s) => ({
            ...s,
            notes: s.notes || `Putusan QA (Nilai Awal Dipertahankan): ${s.score}%`,
          }))
        : indicators.map((ind) => {
            const pilihan = getEnabledOptions(ind);
            const fallbackOpt = pilihan[pilihan.length - 1] || pilihan[0] || DEFAULT_NILAI_OPTIONS[4];
            const selectedNilai = selectedNilaiMap[ind.id] || fallbackOpt.nilai;
            const chosenOpt = pilihan.find((p) => p.nilai === selectedNilai) || fallbackOpt;
            const score = adjustedScores[ind.id] ?? getOptionPercentage(chosenOpt);

            return {
              indicatorId: ind.id,
              score,
              selectedNilai,
              notes: `Putusan QA: Nilai ${selectedNilai} (${score}%)`,
            };
          });

    const finalTotal =
      decisionType === 'DITOLAK'
        ? activeItem.nilaiAwal
        : calculatedRevisedTotal(adjustedScores);

    const payload: KeputusanAkhirData = {
      tanggalKeputusan: new Date().toISOString().replace('T', ' ').slice(0, 19),
      qaName: currentUser?.name || 'Quality Assurance',
      statusPutusan: decisionType,
      nilaiAkhir: finalTotal,
      finalScores,
      catatanPutusanQA: catatanPutusan.trim(),
    };

    submitQaKeputusanAkhir(activeItem.id, payload);
    const targetNo = activeItem.nomorTiket;
    const targetPetugas = activeItem.ticket.namaPetugas;
    const targetTeam = activeItem.petugasTeam || 'TIM';
    setActiveItem(null);

    setToastSuccess(
      `Keputusan akhir tiket ${targetNo} berhasil diterbitkan dengan nilai resmi ${finalTotal}. Nilai akhir telah masuk ke user Petugas (${targetPetugas}) dan user Team Leader (${targetTeam}).`
    );
    setTimeout(() => setToastSuccess(null), 7000);
  };

  return (
    <div className="space-y-6">
      {/* Toast Success / Error */}
      {toastSuccess && (
        <div className="p-4 rounded-xl bg-teal-50 border border-teal-200 text-teal-900 shadow-sm flex items-center justify-between animate-in fade-in">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="w-5 h-5 text-teal-600 shrink-0" />
            <p className="text-xs font-semibold">{toastSuccess}</p>
          </div>
          <button
            onClick={() => setActiveTab('history')}
            className="text-xs text-teal-700 hover:text-teal-800 font-bold underline"
          >
            Lihat Rekap di History & Nilai Akhir
          </button>
        </div>
      )}
      {toastError && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 shadow-sm flex items-center gap-3 animate-in fade-in">
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          <p className="text-xs font-semibold">{toastError}</p>
        </div>
      )}

      {/* Header Banner */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="p-2.5 rounded-xl bg-amber-50 text-amber-700 border border-amber-200">
              <Bell className="w-6 h-6" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold text-slate-900">
                  Inbox Sanggahan Quality Assurance
                </h1>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-teal-100 text-teal-800 border border-teal-200">
                  Asesor: {currentUser?.name || 'QA'}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Sanggahan yang diajukan petugas masuk kembali ke user QA yang melakukan sampling untuk telaah ulang dan penetapan nilai akhir resmi.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200 flex items-center gap-1.5">
              <RotateCcw className="w-3.5 h-3.5 text-amber-700" />
              {pendingRebuttals.length} Total Sanggahan Masuk
            </span>
          </div>
        </div>

        {/* Filter scope buttons */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setQaScope('mine')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                qaScope === 'mine'
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <User className="w-3.5 h-3.5" />
              Sanggahan untuk Saya (QA Penilai)
              <span className={`ml-1 text-[10px] px-1.5 py-0.2 rounded-full ${qaScope === 'mine' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700 font-bold'}`}>
                {myRebuttals.length}
              </span>
            </button>

            <button
              onClick={() => setQaScope('all')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                qaScope === 'all'
                  ? 'bg-slate-800 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              Semua Sanggahan ({pendingRebuttals.length})
            </button>
          </div>

          <div className="text-[11px] text-slate-500">
            Nilai akhir yang ditetapkan QA akan masuk ke <strong>Petugas</strong> dan <strong>Team Leader</strong> sesuai kelompok TIM.
          </div>
        </div>
      </div>

      {/* List of Rebuttals */}
      {displayedRebuttals.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center shadow-2xs space-y-3">
          <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
            <ShieldCheck className="w-6 h-6 text-teal-600" />
          </div>
          <h3 className="text-sm font-bold text-slate-800">
            {qaScope === 'mine' && pendingRebuttals.length > 0
              ? 'Tidak Ada Sanggahan untuk Akun Anda'
              : 'Tidak Ada Sanggahan Menunggu Putusan'}
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {qaScope === 'mine' && pendingRebuttals.length > 0
              ? `Saat ini terdapat ${pendingRebuttals.length} sanggahan masuk yang ditujukan kepada asesor QA lain. Anda dapat melihat daftarnya pada menu Semua Sanggahan.`
              : 'Semua sanggahan dari petugas telah diselesaikan dan diputuskan oleh tim Quality Assurance.'}
          </p>
          <div className="pt-2 flex items-center justify-center gap-2">
            {qaScope === 'mine' && pendingRebuttals.length > 0 && (
              <button
                onClick={() => setQaScope('all')}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-semibold transition"
              >
                Lihat Semua Sanggahan ({pendingRebuttals.length})
              </button>
            )}
            <button
              onClick={() => setActiveTab('history')}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition"
            >
              Buka History & Nilai Akhir
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {displayedRebuttals.map((item, idx) => {
            const isAssignedToMe = isOriginalQaAssessor(item);

            return (
              <div
                key={`qa-inbox-${item.id}-${idx}`}
                className={`rounded-xl border shadow-2xs p-5 transition space-y-4 ${
                  isAssignedToMe
                    ? 'bg-white border-amber-200/90 hover:border-amber-300'
                    : 'bg-slate-50/70 border-slate-200'
                }`}
              >
                {/* Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                  <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                    <span className="font-mono text-xs font-bold text-slate-900 bg-amber-50 text-amber-900 border border-amber-200 px-2 py-0.5 rounded">
                      {item.nomorTiket}
                    </span>
                    <span className="text-xs text-slate-500 flex items-center gap-1">
                      <Clock className="w-3 h-3" /> Tanggal Sanggah: {item.sanggahan?.tanggalSanggah}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="text-xs text-slate-700 font-semibold">
                      Petugas: <strong>{item.sanggahan?.petugasName || item.ticket.namaPetugas}</strong>
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200">
                      {item.petugasTeam || 'TIM'}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="text-xs text-slate-600">
                      Asesor Penilai: <strong className={isAssignedToMe ? 'text-teal-700' : 'text-slate-700'}>{item.qaName} {isAssignedToMe ? '(Anda)' : ''}</strong>
                    </span>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right">
                      <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                        Nilai Awal QA
                      </span>
                      <div className="flex items-center gap-1.5 justify-end mt-0.5">
                        <span className="text-lg font-extrabold text-slate-800">
                          {item.nilaiAwal}
                        </span>
                        <span
                          className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded border ${
                            item.nilaiAwal >= 90
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-rose-50 text-rose-700 border-rose-200'
                          }`}
                        >
                          {item.nilaiAwal >= 90 ? 'Lulus' : 'Tidak Lulus'}
                        </span>
                      </div>
                    </div>
                    {item.sanggahan?.usulanNilai && (
                      <div className="text-right pl-3 border-l border-slate-200">
                        <span className="text-[10px] uppercase font-semibold text-amber-600 block">
                          Usulan Petugas
                        </span>
                        <span className="text-lg font-extrabold text-amber-700">
                          {item.sanggahan.usulanNilai}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Sanggahan Highlight Box */}
                <div className="bg-amber-50/70 rounded-xl border border-amber-200 p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between font-bold text-amber-900 text-xs">
                    <span className="flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-amber-600" />
                      Alasan Sanggahan: {item.sanggahan?.alasanSanggahan}
                    </span>
                  </div>

                  <p className="text-slate-800 whitespace-pre-wrap leading-relaxed bg-white p-3 rounded-lg border border-amber-100">
                    "{item.sanggahan?.argumenPetugas}"
                  </p>

                  {item.sanggahan?.buktiPendukung && (
                    <div className="text-[11px] text-amber-800 font-medium">
                      <strong>Dasar Bukti / Regulasi SOP:</strong> {item.sanggahan.buktiPendukung}
                    </div>
                  )}
                </div>

                {/* Context Summary: Keluhan vs Jawaban */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="bg-slate-50 p-3 rounded-lg border border-slate-200">
                    <span className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                      Keluhan Peserta ({item.ticket.pokokMasalah}):
                    </span>
                    <p className="text-slate-700 line-clamp-3 text-[11px]">
                      {item.ticket.isiKeluhan}
                    </p>
                  </div>
                  <div className="bg-teal-50/30 p-3 rounded-lg border border-teal-200">
                    <span className="text-[10px] font-bold text-teal-800 uppercase block mb-1">
                      Jawaban Petugas ({item.ticket.namaPetugas}):
                    </span>
                    <p className="text-slate-800 line-clamp-3 text-[11px]">
                      {item.ticket.isiJawaban}
                    </p>
                  </div>
                </div>

                {/* Action Button */}
                <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-3">
                  <span className="text-[11px] text-slate-500">
                    {isAssignedToMe
                      ? 'Sanggahan ini masuk ke akun Anda karena Anda yang melakukan sampling pada tiket ini.'
                      : `Hanya dapat dinilai oleh ${item.qaName || 'QA pemberi nilai awal'} selaku asesor yang memberikan nilai awal.`}
                  </span>

                  <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
                    {isAssignedToMe ? (
                      <button
                        onClick={() => handleOpenReview(item)}
                        className="w-full sm:w-auto px-5 py-2 bg-gradient-to-r from-amber-600 to-amber-700 hover:from-amber-700 hover:to-amber-800 text-white rounded-lg text-xs font-bold shadow-xs flex items-center justify-center gap-2 transition cursor-pointer"
                      >
                        <Scale className="w-4 h-4" />
                        Telaah Sanggahan & Tetapkan Nilai Akhir
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled
                        title={`Sanggahan ini hanya dapat dinilai oleh ${item.qaName || 'QA penilai awal'}`}
                        className="w-full sm:w-auto px-4 py-2 bg-slate-100 text-slate-400 border border-slate-200 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 cursor-not-allowed"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        Terkunci (Penilai Awal: {item.qaName || 'QA Lain'})
                      </button>
                    )}

                    {(() => {
                      const resetEligibility = getResetSamplingEligibility(item, calibrations);
                      return (
                        <button
                          type="button"
                          disabled={!resetEligibility.canReset}
                          onClick={() => {
                            if (resetEligibility.canReset) setResetTarget(item);
                          }}
                          title={resetEligibility.reason}
                          className={`px-3 py-2 rounded-lg text-xs font-bold border transition flex items-center justify-center gap-1.5 ${
                            resetEligibility.canReset
                              ? 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200 cursor-pointer'
                              : 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed opacity-70'
                          }`}
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          Reset
                        </button>
                      );
                    })()}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal Telaah & Putusan Akhir QA */}
      {activeItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-900/60 backdrop-blur-xs overflow-y-auto animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl max-w-4xl w-full border border-slate-200 overflow-hidden my-4 max-h-[92vh] flex flex-col">
            {/* Header */}
            <div className="bg-slate-900 px-6 py-4 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-400/30 flex items-center justify-center text-amber-300">
                  <Scale className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold tracking-tight">
                    Keputusan Akhir Sanggahan Mutu oleh Quality Assurance
                  </h3>
                  <p className="text-xs text-slate-400">
                    Tiket: <span className="text-white font-mono">{activeItem.nomorTiket}</span> · Petugas: <strong className="text-white">{activeItem.ticket.namaPetugas}</strong> ({activeItem.petugasTeam || 'TIM'})
                  </p>
                </div>
              </div>

              <div className="text-right">
                <div className="text-[10px] uppercase font-semibold text-slate-400">
                  Nilai Akhir Resmi (Live)
                </div>
                <div className="flex items-center gap-2 justify-end mt-0.5">
                  <span className="text-xl font-extrabold text-amber-300">
                    {decisionType === 'DITOLAK' ? activeItem.nilaiAwal : calculatedRevisedTotal(adjustedScores)}{' '}
                    <span className="text-xs font-normal text-slate-400">/ 100</span>
                  </span>
                  <span
                    className={`text-[10px] font-extrabold px-2 py-0.5 rounded border ${
                      (decisionType === 'DITOLAK' ? activeItem.nilaiAwal : calculatedRevisedTotal(adjustedScores)) >= 90
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                    }`}
                  >
                    {(decisionType === 'DITOLAK' ? activeItem.nilaiAwal : calculatedRevisedTotal(adjustedScores)) >= 90
                      ? 'Lulus'
                      : 'Tidak Lulus'}
                  </span>
                </div>
              </div>
            </div>

            {/* Body */}
            <form onSubmit={handleSubmitDecision} className="p-6 overflow-y-auto space-y-5 flex-grow text-xs">
              {errorMessage && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 font-medium">
                  {errorMessage}
                </div>
              )}

              {/* Sanggahan Details Summary */}
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-2">
                <div className="font-bold text-amber-900 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700" />
                  Argumen Petugas ({activeItem.sanggahan?.alasanSanggahan}):
                </div>
                <p className="text-slate-800 bg-white p-3 rounded-lg border border-amber-100 whitespace-pre-wrap">
                  "{activeItem.sanggahan?.argumenPetugas}"
                </p>
                {activeItem.sanggahan?.buktiPendukung && (
                  <div className="text-[11px] text-amber-800">
                    <strong>Dasar Regulasi:</strong> {activeItem.sanggahan.buktiPendukung}
                  </div>
                )}
              </div>

              {/* Putusan Choice Buttons */}
              <div>
                <label className="block font-bold text-slate-700 mb-2">
                  Pilih Bentuk Putusan Akhir QA *
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button
                    type="button"
                    onClick={() => handleDecisionTypeChange('DITERIMA_PENUH')}
                    className={`p-3 rounded-xl border text-left font-medium transition cursor-pointer ${
                      decisionType === 'DITERIMA_PENUH'
                        ? 'bg-emerald-50 border-emerald-500 text-emerald-900 ring-2 ring-emerald-500'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-xs mb-1">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      Terima Penuh
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Sanggahan terbukti benar sesuai regulasi, nilai disesuaikan penuh.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDecisionTypeChange('DITERIMA_SEBAGIAN')}
                    className={`p-3 rounded-xl border text-left font-medium transition cursor-pointer ${
                      decisionType === 'DITERIMA_SEBAGIAN'
                        ? 'bg-amber-50 border-amber-500 text-amber-900 ring-2 ring-amber-500'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-xs mb-1">
                      <Sliders className="w-4 h-4 text-amber-600" />
                      Terima Sebagian
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Sebagian argumen dapat diterima, revisi indikator tertentu.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDecisionTypeChange('DITOLAK')}
                    className={`p-3 rounded-xl border text-left font-medium transition cursor-pointer ${
                      decisionType === 'DITOLAK'
                        ? 'bg-rose-50 border-rose-500 text-rose-900 ring-2 ring-rose-500'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-xs mb-1">
                      <XCircle className="w-4 h-4 text-rose-600" />
                      Tolak Sanggahan
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Pertahankan nilai awal QA, penjelasan belum memenuhi SOP.
                    </p>
                  </button>
                </div>
              </div>

              {/* Adjust Indikator Scores if accepted partial/full */}
              {decisionType !== 'DITOLAK' && (
                <div className="space-y-3 pt-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                      <Sliders className="w-3.5 h-3.5 text-teal-700" />
                      Penilaian per Indikator Mutu (Sesuai Pilihan Indikator & Bobot)
                    </h3>
                    <span className="text-xs text-slate-500 font-medium">
                      Total Bobot:{' '}
                      <span className={totalIndicatorWeight === 100 ? 'text-teal-700 font-bold' : 'text-rose-600 font-bold'}>
                        {totalIndicatorWeight}%
                      </span>
                    </span>
                  </div>

                  <div className="space-y-3.5">
                    {indicators.map((ind, idx) => {
                      const pilihanNilai = getEnabledOptions(ind);
                      const fallbackOpt = pilihanNilai[pilihanNilai.length - 1] || pilihanNilai[0] || DEFAULT_NILAI_OPTIONS[4];
                      const currentNilai = selectedNilaiMap[ind.id] || fallbackOpt.nilai;
                      const selectedOptObj = pilihanNilai.find((p) => p.nilai === currentNilai) || fallbackOpt;
                      const currentScore = adjustedScores[ind.id] ?? getOptionPercentage(selectedOptObj);
                      const initialEntry = activeItem.scores.find((s) => s.indicatorId === ind.id);

                      return (
                        <div
                          key={`qa-adj-ind-${ind.id}-${idx}`}
                          className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-3"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="min-w-6 h-6 px-1.5 rounded-lg bg-teal-700 text-white font-extrabold text-[10px] flex items-center justify-center">
                                  {ind.nomorSOP ?? idx + 1}
                                </span>
                                <h4 className="font-bold text-xs text-slate-900">{ind.nama}</h4>
                                <span className="text-[10px] font-bold bg-teal-100 text-teal-800 px-1.5 py-0.5 rounded">
                                  Bobot {ind.bobot}%
                                </span>
                                {initialEntry && (
                                  <span className="text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 px-1.5 py-0.5 rounded">
                                    Awal: {initialEntry.selectedNilai ? `Nilai ${initialEntry.selectedNilai} (${initialEntry.score}%)` : `${initialEntry.score}%`}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-500 mt-1 pl-7">
                                {ind.deskripsi}
                              </p>
                            </div>

                            <div className="flex items-center gap-2 shrink-0 pl-7 sm:pl-0">
                              <label className="text-[11px] font-bold text-slate-600">Pilih Nilai:</label>
                              <select
                                value={currentNilai}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setSelectedNilaiMap((prev) => ({ ...prev, [ind.id]: val }));
                                  const chosenOpt = pilihanNilai.find((p) => p.nilai === val);
                                  const numScore = getOptionPercentage(chosenOpt);
                                  setAdjustedScores((prev) => ({ ...prev, [ind.id]: numScore }));
                                }}
                                className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
                              >
                                {pilihanNilai.map((opt, oIdx) => (
                                  <option key={`qa-rev-opt-${ind.id}-${opt.nilai}-${oIdx}`} value={opt.nilai}>
                                    Nilai {opt.nilai} - {opt.label} ({getOptionPercentage(opt)}%)
                                  </option>
                                ))}
                              </select>
                              <span className="bg-teal-700 text-white font-extrabold text-xs px-2.5 py-1.5 rounded-lg shadow-2xs">
                                {currentScore}%
                              </span>
                            </div>
                          </div>

                          {selectedOptObj?.referensiKetentuan && (
                            <div className="pl-7 bg-white/80 rounded-lg p-2.5 border border-slate-200 text-[11px] text-slate-600">
                              <span className="font-bold text-teal-800">Referensi Nilai {currentNilai}:</span>{' '}
                              {selectedOptObj.referensiKetentuan}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Catatan Putusan QA */}
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Catatan Resmi Putusan Akhir Asesor Quality Assurance *
                </label>
                <textarea
                  rows={3}
                  required
                  value={catatanPutusan}
                  onChange={(e) => setCatatanPutusan(e.target.value)}
                  placeholder="Jelaskan dasar pertimbangan putusan akhir ini secara objektif. Catatan ini akan masuk ke Petugas dan Team Leader..."
                  className="w-full p-3 rounded-lg border border-slate-300 focus:ring-2 focus:ring-amber-500 bg-white"
                />
              </div>

              {/* Footer */}
              <div className="pt-4 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3">
                <div className="text-[11px] text-slate-500">
                  Nilai akhir akan langsung masuk ke user Petugas (<strong>{activeItem.ticket.namaPetugas}</strong>) dan Team Leader (<strong>{activeItem.petugasTeam || 'TIM'}</strong>).
                </div>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => setActiveItem(null)}
                    className="w-full sm:w-auto px-4 py-2 border border-slate-300 rounded-lg text-slate-700 font-semibold hover:bg-slate-50 transition cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    className="w-full sm:w-auto px-5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white font-bold rounded-lg shadow-xs flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <FileCheck className="w-4 h-4 text-emerald-200" />
                    Tetapkan Nilai Akhir Resmi
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
      <ResetSamplingModal
        target={resetTarget}
        isResetting={isResetting}
        onClose={() => {
          if (!isResetting) setResetTarget(null);
        }}
        onConfirm={handleConfirmReset}
      />
    </div>
  );
};
