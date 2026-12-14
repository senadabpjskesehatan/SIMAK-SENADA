import React, { useState, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { cleanCategory, normalizeRating } from '../utils/csvParser';
import { buildAgentTeamMap, formatTeamLabel, isAgentInTeam } from '../utils/teamUtils';
import { DashboardAnalysisView } from './DashboardAnalysisView';
import { DashboardResetView } from './DashboardResetView';
import {
  TrendingUp,
  Award,
  AlertCircle,
  Star,
  CheckCircle2,
  Clock,
  Filter,
  Users,
  Calendar,
  Layers,
  ArrowUpRight,
  ShieldAlert,
  Sparkles,
  PieChart,
  BarChart3,
  FileSearch,
  RotateCcw,
} from 'lucide-react';

export const DashboardView: React.FC = () => {
  const {
    tickets,
    evaluations,
    indicators,
    filters,
    setFilters,
    filteredTickets,
    filteredEvaluations,
    setActiveTab,
    currentUser,
    users,
  } = useApp();

  const [dashboardSubTab, setDashboardSubTab] = useState<'ringkasan' | 'analisis' | 'reset'>('ringkasan');

  const role = currentUser?.role;

  const teamLabel = formatTeamLabel(currentUser?.team);

  const agentTeamMap = useMemo(() => buildAgentTeamMap(users), [users]);

  // List of unique agents (cascading, strictly scoped to team for Team Leader)
  const agentList = useMemo(() => {
    const set = new Set<string>();
    tickets.forEach((t) => {
      if (role === 'team_leader' && !isAgentInTeam(t.namaPetugas, undefined, currentUser?.team, agentTeamMap)) {
        return;
      }
      if (role === 'petugas' && currentUser?.name && t.namaPetugas.trim().toLowerCase() !== currentUser.name.trim().toLowerCase()) {
        return;
      }
      let match = true;
      if (filters.kategori !== 'all' && t.kategori !== filters.kategori) match = false;
      if (match && t.namaPetugas) set.add(t.namaPetugas);
    });
    return Array.from(set).sort();
  }, [tickets, filters, role, currentUser, agentTeamMap]);

  // Real-time KPIs
  const totalTickets = filteredTickets.length;
  const sampledTickets = filteredEvaluations.length;
  const samplingRate = totalTickets > 0 ? Math.round((sampledTickets / totalTickets) * 100) : 0;

  // Scoped evaluations for Rata-rata Nilai Mutu KPI card:
  // - petugas: hanya evaluasi milik user petugas yang sedang login
  // - team_leader: hanya evaluasi milik anggota tim yang dipimpin
  const qualityScoreEvaluations = useMemo(() => {
    if (role === 'petugas' && currentUser?.name) {
      const targetName = currentUser.name.trim().toLowerCase();
      return filteredEvaluations.filter(
        (e) => e.ticket.namaPetugas.trim().toLowerCase() === targetName
      );
    }

    if (role === 'team_leader') {
      return filteredEvaluations.filter((e) =>
        isAgentInTeam(e.ticket.namaPetugas, e.petugasTeam, currentUser?.team, agentTeamMap)
      );
    }

    return filteredEvaluations;
  }, [filteredEvaluations, role, currentUser, agentTeamMap]);

  const qualitySampleCount = qualityScoreEvaluations.length;

  // Average Quality Score (based on nilaiFinal)
  const averageQualityScore = useMemo(() => {
    if (qualityScoreEvaluations.length === 0) return 0;
    const sum = qualityScoreEvaluations.reduce((acc, curr) => acc + curr.nilaiFinal, 0);
    return Math.round((sum / qualityScoreEvaluations.length) * 10) / 10;
  }, [qualityScoreEvaluations]);

  // Score Predicate (Ketentuan: Di atas 90 = Lulus [Warna Hijau], Di bawah 90 = Tidak Lulus [Warna Merah])
  const getScorePredicate = (score: number, totalCount?: number) => {
    if (totalCount !== undefined && totalCount === 0) {
      return { label: 'Belum Ada Penilaian', color: 'text-slate-600 bg-slate-50 border-slate-200' };
    }
    if (score >= 90) {
      return { label: 'Lulus', color: 'text-emerald-700 bg-emerald-50 border-emerald-200' };
    }
    return { label: 'Tidak Lulus', color: 'text-rose-700 bg-rose-50 border-rose-200' };
  };

  // Rebuttal / Dispute Rate
  const rebuttedEvaluations = useMemo(() => {
    return filteredEvaluations.filter((e) => e.sanggahan !== undefined);
  }, [filteredEvaluations]);

  const disputeRate = sampledTickets > 0
    ? Math.round((rebuttedEvaluations.length / sampledTickets) * 100)
    : 0;

  // Participant Satisfaction CSAT = (Rating 4 + Rating 5) / Total Rating 1-5; 0, empty, null, and invalid values are excluded
  const { satisfactionRate, satisfiedCount, ratedTicketCount, unratedTicketCount } = useMemo(() => {
    let satisfied = 0;
    let rated = 0;
    let unrated = 0;

    for (const t of filteredTickets) {
      const validRating = normalizeRating(t?.rating);
      if (validRating !== null) {
        rated += 1;
        if (validRating >= 4 && validRating <= 5) {
          satisfied += 1;
        }
      } else {
        unrated += 1;
      }
    }

    if (rated === 0) {
      return {
        satisfactionRate: 0,
        satisfiedCount: 0,
        ratedTicketCount: 0,
        unratedTicketCount: unrated,
      };
    }

    return {
      satisfactionRate: Math.round(((satisfied / rated) * 100) * 10 + Number.EPSILON) / 10,
      satisfiedCount: satisfied,
      ratedTicketCount: rated,
      unratedTicketCount: unrated,
    };
  }, [filteredTickets]);

  // Performance per Agent Leaderboard
  const { agentPerformance, totalRankedAgents } = useMemo(() => {
    const isPetugasRole = role === 'petugas' && !!currentUser?.name;

    // For petugas users, calculate full ranking across all agents for the active period/category/status
    // before isolating the logged-in user's own row so their true rank position is preserved.
    const sourceTickets = isPetugasRole
      ? tickets.filter((t) => {
          if (filters.kategori !== 'all' && t.kategori !== filters.kategori) return false;
          if (filters.periode !== 'all') {
            const ticketDate = new Date(t.tanggalTiket);
            const today = new Date();
            if (filters.periode === 'today') {
              if (ticketDate.toISOString().slice(0, 10) !== today.toISOString().slice(0, 10)) return false;
            } else if (filters.periode === '7days') {
              const diffDays = (today.getTime() - ticketDate.getTime()) / (1000 * 3600 * 24);
              if (diffDays > 7 || diffDays < 0) return false;
            } else if (filters.periode === '30days') {
              const diffDays = (today.getTime() - ticketDate.getTime()) / (1000 * 3600 * 24);
              if (diffDays > 30 || diffDays < 0) return false;
            }
          }
          return true;
        })
      : filteredTickets;

    const sourceEvaluations = isPetugasRole
      ? evaluations.filter((e) => {
          if (filters.kategori !== 'all' && e.ticket.kategori !== filters.kategori) return false;
          if (filters.status !== 'all' && e.status !== filters.status) return false;
          if (filters.periode !== 'all') {
            const evalDate = new Date(e.tanggalSampling);
            const today = new Date();
            if (filters.periode === 'today') {
              if (evalDate.toISOString().slice(0, 10) !== today.toISOString().slice(0, 10)) return false;
            } else if (filters.periode === '7days') {
              const diffDays = (today.getTime() - evalDate.getTime()) / (1000 * 3600 * 24);
              if (diffDays > 7 || diffDays < 0) return false;
            } else if (filters.periode === '30days') {
              const diffDays = (today.getTime() - evalDate.getTime()) / (1000 * 3600 * 24);
              if (diffDays > 30 || diffDays < 0) return false;
            }
          }
          return true;
        })
      : filteredEvaluations;

    const map = new Map<string, { total: number; sampled: number; scoreSum: number; disputes: number; ratings: number[] }>();

    sourceTickets.forEach((t) => {
      const current = map.get(t.namaPetugas) || { total: 0, sampled: 0, scoreSum: 0, disputes: 0, ratings: [] };
      current.total += 1;
      const ratingNum = normalizeRating(t?.rating);
      if (ratingNum !== null) {
        current.ratings.push(ratingNum);
      }
      map.set(t.namaPetugas, current);
    });

    sourceEvaluations.forEach((e) => {
      const agent = e.ticket.namaPetugas;
      const current = map.get(agent) || { total: 0, sampled: 0, scoreSum: 0, disputes: 0, ratings: [] };
      current.sampled += 1;
      current.scoreSum += e.nilaiFinal;
      if (e.sanggahan) current.disputes += 1;
      map.set(agent, current);
    });

    const ranked = Array.from(map.entries())
      .map(([name, stat]) => {
        const avgScore = stat.sampled > 0 ? Math.round((stat.scoreSum / stat.sampled) * 10) / 10 : 0;
        const avgRating = stat.ratings.length > 0
          ? Math.round((stat.ratings.reduce((a, b) => a + b, 0) / stat.ratings.length) * 10 + Number.EPSILON) / 10
          : 0;
        return {
          name,
          totalTickets: stat.total,
          sampledCount: stat.sampled,
          averageScore: avgScore,
          disputes: stat.disputes,
          rating: avgRating,
        };
      })
      .sort((a, b) => b.averageScore - a.averageScore)
      .map((item, idx) => ({
        ...item,
        rank: idx + 1,
      }));

    if (isPetugasRole && currentUser?.name) {
      const targetName = currentUser.name.trim().toLowerCase();
      const filteredOwn = ranked.filter((item) => {
        const matchesUser = item.name.trim().toLowerCase() === targetName;
        const matchesFilter = filters.namaPetugas === 'all' || item.name === filters.namaPetugas;
        return matchesUser && matchesFilter;
      });
      return { agentPerformance: filteredOwn, totalRankedAgents: ranked.length };
    }

    return { agentPerformance: ranked, totalRankedAgents: ranked.length };
  }, [tickets, evaluations, filteredTickets, filteredEvaluations, filters, role, currentUser]);

  // Performance per Indicator breakdown (scoped to user for petugas, team for team_leader)
  const indicatorStats = useMemo(() => {
    return indicators.map((ind) => {
      let scoreSum = 0;
      let count = 0;

      qualityScoreEvaluations.forEach((evalItem) => {
        const scoreSource =
          evalItem.keputusanAkhir?.finalScores && evalItem.keputusanAkhir.finalScores.length > 0
            ? evalItem.keputusanAkhir.finalScores
            : evalItem.scores;
        const found = scoreSource.find((s) => s.indicatorId === ind.id);
        if (found) {
          scoreSum += found.score;
          count += 1;
        }
      });

      const avg = count > 0 ? Math.round(scoreSum / count) : 0;
      return {
        ...ind,
        averageScore: avg,
        evalCount: count,
      };
    });
  }, [indicators, qualityScoreEvaluations]);

  // Category Distribution from synced sheet data
  const categoryStats = useMemo(() => {
    const counts: Record<string, number> = {};
    filteredTickets.forEach((t) => {
      const cat = cleanCategory(t.kategori) || t.kategori || 'Informasi';
      counts[cat] = (counts[cat] || 0) + 1;
    });

    const standardOrder: Record<string, number> = {
      'Informasi': 1,
      'Permintaan': 2,
      'Pengaduan': 3,
    };

    const list = Object.keys(counts).sort(
      (a, b) => (standardOrder[a] || 99) - (standardOrder[b] || 99) || a.localeCompare(b)
    );

    const info = counts['Informasi'] || 0;
    const minta = counts['Permintaan'] || 0;
    const aduan = counts['Pengaduan'] || 0;

    return {
      counts,
      list,
      informasi: info,
      permintaan: minta,
      pengaduan: aduan,
      Informasi: info,
      Permintaan: minta,
      Pengaduan: aduan,
      total: filteredTickets.length,
    };
  }, [filteredTickets]);

  const predicate = getScorePredicate(averageQualityScore, qualitySampleCount);

  return (
    <div className="space-y-6">
      {/* Sub-menu Toggle Bar */}
      <div className="bg-white rounded-xl border border-slate-200 p-2 shadow-2xs flex items-center justify-between">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setDashboardSubTab('ringkasan')}
            className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition ${
              dashboardSubTab === 'ringkasan'
                ? 'bg-teal-600 text-white shadow-xs'
                : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}
          >
            <BarChart3 className="w-4 h-4" /> Ringkasan Mutu & Statistik
          </button>
          <button
            onClick={() => setDashboardSubTab('analisis')}
            className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition ${
              dashboardSubTab === 'analisis'
                ? 'bg-teal-600 text-white shadow-xs'
                : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}
          >
            <FileSearch className="w-4 h-4" /> Analisis & Rekomendasi
          </button>
          {currentUser?.role === 'admin' && (
            <button
              onClick={() => setDashboardSubTab('reset')}
              className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition ${
                dashboardSubTab === 'reset'
                  ? 'bg-rose-600 text-white shadow-xs'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
              }`}
            >
              <RotateCcw className="w-4 h-4" /> Reset & Hapus Nilai
            </button>
          )}
        </div>
        <div className="text-xs text-slate-500 font-medium px-3 hidden sm:block">
          Modul Dashboard Mutu & Analisis
        </div>
      </div>

      {/* No tickets synced notice */}
      {tickets.length === 0 && (
        <div className="bg-gradient-to-r from-teal-50 to-emerald-50 border border-teal-200 rounded-xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-2xs">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-teal-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Sparkles className="w-5 h-5 text-amber-300" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Belum Ada Data Tiket yang Tersinkron</h3>
              <p className="text-xs text-slate-600">
                Aplikasi beroperasi secara murni tanpa data default (mock). Silakan lakukan sinkronisasi data dari tautan Google Sheet untuk mulai memantau dan menganalisis kualitas pelayanan.
              </p>
            </div>
          </div>
          {role === 'qa' && (
            <button
              onClick={() => setActiveTab('google-sheet')}
              className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-lg text-xs font-bold shadow-xs transition shrink-0"
            >
              Sinkronkan Google Sheet Sekarang
            </button>
          )}
        </div>
      )}

      {dashboardSubTab === 'analisis' ? (
        <DashboardAnalysisView />
      ) : dashboardSubTab === 'reset' ? (
        <DashboardResetView />
      ) : (
        <div className="space-y-6">
      {/* Realtime Filters Bar */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-teal-700" />
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800">
              Filter Realtime Evaluasi
            </h2>
            <span className="text-xs text-slate-400">·</span>
            <span className="text-xs text-slate-500">
              Perubahan filter langsung memperbarui seluruh grafik & metrik
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Periode Filter */}
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-600 flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5 text-slate-400" /> Periode:
              </span>
              <select
                value={filters.periode}
                onChange={(e) => setFilters((prev) => ({ ...prev, periode: e.target.value as any }))}
                className="text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-teal-500"
              >
                <option value="all">Semua Periode</option>
                <option value="today">Hari Ini</option>
                <option value="7days">7 Hari Terakhir</option>
                <option value="30days">30 Hari Terakhir</option>
              </select>
            </div>

            {/* Nama Petugas Filter */}
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-600 flex items-center gap-1">
                <Users className="w-3.5 h-3.5 text-slate-400" /> Petugas:
              </span>
              <select
                value={filters.namaPetugas}
                onChange={(e) => setFilters((prev) => ({ ...prev, namaPetugas: e.target.value }))}
                className="text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-teal-500 max-w-[180px]"
              >
                <option value="all">Semua Petugas ({agentList.length})</option>
                {agentList.map((agent, idx) => (
                  <option key={`dash-ag-${agent}-${idx}`} value={agent}>
                    {agent}
                  </option>
                ))}
              </select>
            </div>

            {/* Reset Button */}
            {(filters.periode !== 'all' || filters.namaPetugas !== 'all') && (
              <button
                onClick={() => setFilters({ periode: 'all', namaPetugas: 'all', kategori: 'all', status: 'all' })}
                className="text-xs text-slate-500 hover:text-slate-800 underline transition"
              >
                Reset Filter
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Primary KPI Metrics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Nilai Mutu Akhir */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              {role === 'petugas'
                ? 'Rata-rata Nilai Mutu Anda'
                : role === 'team_leader'
                ? `Rata-rata Nilai Mutu${teamLabel ? ` (${teamLabel})` : ''}`
                : 'Rata-rata Nilai Mutu'}
            </span>
            <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold text-slate-900">
              {qualitySampleCount > 0 ? averageQualityScore.toFixed(1) : '-'}
            </span>
            <span className="text-xs text-slate-400">/ 100</span>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${predicate.color}`}>
              {predicate.label}
            </span>
            <span className="text-[11px] text-slate-400">dari {qualitySampleCount} sampling</span>
          </div>
        </div>

        {/* Card 2: Sampling Coverage */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Rasio Sampling Jawaban
            </span>
            <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-700 flex items-center justify-center">
              <Layers className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold text-slate-900">{samplingRate}%</span>
            <span className="text-xs text-slate-500">
              ({sampledTickets} / {totalTickets} tiket)
            </span>
          </div>
          <div className="mt-2.5 w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
            <div
              className="bg-blue-600 h-1.5 rounded-full transition-all duration-500"
              style={{ width: `${Math.min(100, samplingRate)}%` }}
            ></div>
          </div>
        </div>

        {/* Card 3: Komposisi Kategori Data Sheet */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Komposisi Kategori
            </span>
            <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center">
              <PieChart className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3">
            <div className="flex items-baseline justify-between mb-2">
              <span className="text-3xl font-extrabold text-slate-900">{totalTickets}</span>
              <span className="text-xs text-slate-500">Tiket Terdata</span>
            </div>
            {/* 3 Categories: Informasi, Permintaan, Pengaduan (sesuai kolom KATEGORI data sheet) */}
            <div className="grid grid-cols-3 gap-1.5 pt-2 border-t border-slate-100 text-center">
              <div className="bg-blue-50/70 border border-blue-100 rounded-lg py-1.5 px-1">
                <span className="text-[10px] font-semibold text-blue-700 block truncate">Informasi</span>
                <span className="text-sm font-bold text-blue-900">{categoryStats.informasi}</span>
              </div>
              <div className="bg-amber-50/70 border border-amber-100 rounded-lg py-1.5 px-1">
                <span className="text-[10px] font-semibold text-amber-700 block truncate">Permintaan</span>
                <span className="text-sm font-bold text-amber-900">{categoryStats.permintaan}</span>
              </div>
              <div className="bg-teal-50/70 border border-teal-100 rounded-lg py-1.5 px-1">
                <span className="text-[10px] font-semibold text-teal-700 block truncate">Pengaduan</span>
                <span className="text-sm font-bold text-teal-900">{categoryStats.pengaduan}</span>
              </div>
            </div>
            {/* Kategori lain dari sheet jika ada */}
            {categoryStats.list.filter((c) => !['Informasi', 'Permintaan', 'Pengaduan'].includes(c)).length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1 text-[10px]">
                {categoryStats.list
                  .filter((c) => !['Informasi', 'Permintaan', 'Pengaduan'].includes(c))
                  .map((c, idx) => (
                    <span key={`cat-extra-${c}-${idx}`} className="bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded font-medium">
                      {c}: {categoryStats.counts[c]}
                    </span>
                  ))}
              </div>
            )}
          </div>
        </div>

        {/* Card 4: Kepuasan Peserta */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Rating Kepuasan Peserta
            </span>
            <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center">
              <Star className="w-4 h-4 fill-emerald-500 text-emerald-500" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold text-slate-900">
              {ratedTicketCount > 0 ? `${satisfactionRate.toFixed(1)}%` : '-'}
            </span>
            <span className="text-xs text-slate-400">
              {ratedTicketCount > 0 ? `(${satisfiedCount} / ${ratedTicketCount} tiket)` : 'Rating 4 & 5 / 1–5'}
            </span>
          </div>
          <div className="mt-2 flex items-center gap-1 text-[11px] text-slate-500">
            <span className="text-emerald-700 font-medium">
              {ratedTicketCount > 0
                ? unratedTicketCount > 0
                  ? `Rating 4 & 5 dari rating 1–5 (${unratedTicketCount} nilai 0/kosong tidak dihitung)`
                  : `Rating 4 & 5 dari ${ratedTicketCount} tiket berating 1–5`
                : unratedTicketCount > 0
                  ? `Belum ada rating 1–5 (${unratedTicketCount} nilai 0/kosong tidak dihitung)`
                  : 'Belum ada data rating 1–5'}
            </span>
          </div>
        </div>
      </div>

      {/* Row 2: Visual Charts & Analytics */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left 2 Cols: Agent Performance Leaderboard */}
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-5 shadow-2xs">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {role === 'petugas'
                  ? 'Peringkat & Kinerja Mutu Jawaban Anda'
                  : role === 'team_leader'
                  ? `Peringkat & Kinerja Mutu Jawaban Petugas${teamLabel ? ` (${teamLabel})` : ''}`
                  : 'Peringkat & Kinerja Mutu Jawaban Petugas'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {role === 'petugas'
                  ? `Menampilkan peringkat pribadi Anda${totalRankedAgents > 0 ? ` dari ${totalRankedAgents} petugas` : ''} setelah rekonsiliasi sanggahan QA`
                  : role === 'team_leader'
                  ? teamLabel
                    ? `Menampilkan peringkat petugas anggota ${teamLabel} setelah rekonsiliasi sanggahan QA`
                    : 'Akun Team Leader Anda belum ditetapkan ke kelompok TIM oleh Admin.'
                  : 'Nilai akhir resmi setelah rekonsiliasi sanggahan QA'}
              </p>
            </div>
            {['qa', 'team_leader', 'petugas'].includes(role || '') ? (
              <button
                onClick={() => setActiveTab('history')}
                className="text-xs font-semibold text-teal-700 hover:text-teal-800 flex items-center gap-1"
              >
                Lihat History <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                onClick={() => setActiveTab('kalibrasi')}
                className="text-xs font-semibold text-purple-700 hover:text-purple-800 flex items-center gap-1"
              >
                Lihat Kalibrasi <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                  <th className="py-2.5 px-3">Petugas</th>
                  <th className="py-2.5 px-3 text-center">Tiket</th>
                  <th className="py-2.5 px-3 text-center">Disampling</th>
                  <th className="py-2.5 px-3 text-center">Sanggahan</th>
                  <th className="py-2.5 px-3">Skor Mutu Rata-rata</th>
                  <th className="py-2.5 px-3 text-right">Predikat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {agentPerformance.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-400">
                      {role === 'petugas'
                        ? 'Belum ada data peringkat mutu untuk akun Anda pada filter saat ini.'
                        : 'Tidak ada data petugas yang cocok dengan filter saat ini.'}
                    </td>
                  </tr>
                ) : (
                  agentPerformance.map((agent, idx) => {
                    const agentPred = getScorePredicate(agent.averageScore);
                    return (
                      <tr key={`agent-perf-${agent.name || 'unnamed'}-${idx}`} className="hover:bg-slate-50 transition">
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2">
                            <span
                              title={`Peringkat ${agent.rank} dari ${totalRankedAgents} petugas`}
                              className="w-5 h-5 rounded-full bg-slate-100 text-slate-600 font-bold text-[10px] flex items-center justify-center"
                            >
                              {agent.rank}
                            </span>
                            <span className="font-semibold text-slate-800">{agent.name}</span>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-center text-slate-600">{agent.totalTickets}</td>
                        <td className="py-3 px-3 text-center font-medium text-teal-700">
                          {agent.sampledCount}
                        </td>
                        <td className="py-3 px-3 text-center">
                          {agent.disputes > 0 ? (
                            <span className="text-amber-700 font-semibold">{agent.disputes}</span>
                          ) : (
                            <span className="text-slate-400">0</span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900 w-8">
                              {agent.averageScore > 0 ? agent.averageScore : '-'}
                            </span>
                            <div className="w-24 bg-slate-100 rounded-full h-2 overflow-hidden">
                              <div
                                className={`h-2 rounded-full ${
                                  agent.averageScore >= 85
                                    ? 'bg-emerald-500'
                                    : agent.averageScore >= 75
                                    ? 'bg-teal-500'
                                    : 'bg-amber-500'
                                }`}
                                style={{ width: `${Math.min(100, agent.averageScore)}%` }}
                              ></div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right">
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded border ${agentPred.color}`}>
                            {agentPred.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right Col: Performance per Indikator Mutu */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {role === 'petugas'
                    ? 'Capaian per Indikator Mutu Anda'
                    : role === 'team_leader'
                    ? `Capaian per Indikator Mutu${teamLabel ? ` (${teamLabel})` : ''}`
                    : 'Capaian per Indikator Mutu'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {role === 'petugas'
                    ? 'Distribusi nilai pribadi Anda berdasarkan bobot indikator aktif'
                    : role === 'team_leader'
                    ? teamLabel
                      ? `Distribusi nilai ${teamLabel} berdasarkan bobot indikator aktif`
                      : 'Akun Team Leader Anda belum ditetapkan ke kelompok TIM oleh Admin'
                    : 'Distribusi nilai berdasarkan bobot indikator aktif'}
                </p>
              </div>
              {role === 'qa' && (
                <button
                  onClick={() => setActiveTab('indicators')}
                  className="text-xs font-semibold text-teal-700 hover:text-teal-800"
                >
                  Ubah Bobot
                </button>
              )}
            </div>

            <div className="space-y-4">
              {indicatorStats.map((ind, idx) => (
                <div key={`dash-ind-${ind.id}-${idx}`} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700 truncate max-w-[200px]" title={ind.nama}>
                      {ind.nama}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-semibold text-slate-500 bg-slate-100 px-1.5 py-0.2 rounded">
                        Bobot {ind.bobot}%
                      </span>
                      <span className="font-bold text-slate-900">
                        {ind.evalCount > 0 ? ind.averageScore : '-'}
                      </span>
                    </div>
                  </div>
                  <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-teal-600 h-2 rounded-full transition-all duration-300"
                      style={{ width: `${ind.evalCount > 0 ? ind.averageScore : 0}%` }}
                    ></div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Category distribution footer */}
          <div className="pt-5 mt-5 border-t border-slate-100">
            <div className="text-xs font-semibold text-slate-700 mb-2">Komposisi Tiket</div>
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-blue-500"></span>
                <span className="text-slate-600">Informasi:</span>
                <span className="font-bold text-slate-900">{categoryStats.Informasi}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-amber-500"></span>
                <span className="text-slate-600">Permintaan:</span>
                <span className="font-bold text-slate-900">{categoryStats.Permintaan}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-teal-600"></span>
                <span className="text-slate-600">Pengaduan:</span>
                <span className="font-bold text-slate-900">{categoryStats.Pengaduan}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Row 3: Quick Action & Live Stream */}
      <div className="bg-gradient-to-r from-teal-900 to-slate-900 text-white rounded-xl p-5 shadow-sm flex flex-col md:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-teal-500/20 border border-teal-400/30 flex items-center justify-center text-teal-300 shrink-0">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <h4 className="font-bold text-sm">
              {role === 'qa'
                ? 'Ingin Melakukan Sampling Jawaban Sekarang?'
                : role === 'admin' || role === 'pusat'
                ? 'Uji Banding & Kalibrasi Nilai Sampling'
                : 'Pusat Layanan & Monitoring Mutu Petugas'}
            </h4>
            <p className="text-xs text-teal-200 mt-0.5">
              {role === 'qa'
                ? 'Ambil sampel jawaban petugas secara acak atau pilih spesifik, lalu manfaatkan penilaian otomatis AI berbasis indikator aktif.'
                : role === 'admin' || role === 'pusat'
                ? 'Lakukan kalibrasi objektif dari jawaban yang telah disampling oleh Quality Assurance dengan sistem acak.'
                : 'Pantau hasil penilaian mutu sampling dan perkembangan sanggahan layanan informasi dan pengaduan.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 w-full md:w-auto shrink-0">
          {role === 'qa' && (
            <>
              <button
                onClick={() => setActiveTab('sampling')}
                className="w-full md:w-auto px-4 py-2 bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold rounded-lg text-xs shadow-xs transition"
              >
                Mulai Sampling Jawaban QA
              </button>
              <button
                onClick={() => setActiveTab('google-sheet')}
                className="w-full md:w-auto px-4 py-2 bg-white/10 hover:bg-white/20 text-white font-medium rounded-lg text-xs transition"
              >
                Sinkronkan Data Sheet
              </button>
            </>
          )}

          {role === 'admin' && (
            <>
              <button
                onClick={() => setActiveTab('kalibrasi')}
                className="w-full md:w-auto px-4 py-2 bg-purple-500 hover:bg-purple-400 text-slate-950 font-bold rounded-lg text-xs shadow-xs transition"
              >
                Isi Kalibrasi Mutu
              </button>
              <button
                onClick={() => setActiveTab('users-management')}
                className="w-full md:w-auto px-4 py-2 bg-white/10 hover:bg-white/20 text-white font-medium rounded-lg text-xs transition"
              >
                Kelola Manajemen User
              </button>
            </>
          )}

          {role === 'pusat' && (
            <button
              onClick={() => setActiveTab('kalibrasi')}
              className="w-full md:w-auto px-4 py-2 bg-purple-500 hover:bg-purple-400 text-slate-950 font-bold rounded-lg text-xs shadow-xs transition"
            >
              Buka Modul Kalibrasi Mutu
            </button>
          )}

          {(role === 'petugas' || role === 'team_leader') && (
            <>
              <button
                onClick={() => setActiveTab('inbox-petugas')}
                className="w-full md:w-auto px-4 py-2 bg-blue-500 hover:bg-blue-400 text-slate-950 font-bold rounded-lg text-xs shadow-xs transition"
              >
                Inbox Hasil Sampling
              </button>
              <button
                onClick={() => setActiveTab('history')}
                className="w-full md:w-auto px-4 py-2 bg-white/10 hover:bg-white/20 text-white font-medium rounded-lg text-xs transition"
              >
                Lihat History & Nilai Akhir
              </button>
            </>
          )}
        </div>
      </div>
    </div>
      )}
    </div>
  );
};
