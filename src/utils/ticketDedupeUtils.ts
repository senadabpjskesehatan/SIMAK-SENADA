import { SamplingEvaluation, Ticket } from '../types';

export interface DeduplicateTicketsResult {
  tickets: Ticket[];
  removedCount: number;
  keptSampledCount: number;
  duplicateGroupsCount: number;
  changed: boolean;
}

const EVAL_STATUS_RANK: Record<string, number> = {
  MENUNGGU_REVIEW_PETUGAS: 1,
  PROSES_SANGGAHAN: 2,
  SELESAI_DITERIMA: 3,
  KEPUTUSAN_AKHIR: 4,
};

export function pickBetterEvaluationRecord(
  a: SamplingEvaluation,
  b: SamplingEvaluation
): SamplingEvaluation {
  const scoreA =
    (EVAL_STATUS_RANK[a.status] || 0) * 100 +
    (a.isCalibrated ? 50 : 0) +
    (a.history?.length || 0);
  const scoreB =
    (EVAL_STATUS_RANK[b.status] || 0) * 100 +
    (b.isCalibrated ? 50 : 0) +
    (b.history?.length || 0);
  return scoreB >= scoreA ? b : a;
}

export function normalizeTicketNumberKey(no: unknown): string {
  return String(no ?? '').trim().toLowerCase();
}

export function deduplicateEvaluationsByTicketNumber(
  evaluations: SamplingEvaluation[],
  deletedIds?: Set<string>
): { evaluations: SamplingEvaluation[]; removedCount: number } {
  const byTicketNo = new Map<string, SamplingEvaluation>();
  let removedCount = 0;

  for (const ev of evaluations) {
    if (!ev || !ev.id) continue;
    if (deletedIds && deletedIds.has(ev.id)) continue;
    const normNo = normalizeTicketNumberKey(ev.nomorTiket || ev.ticket?.nomorTiket);
    const key = normNo || `__id_${ev.id}`;
    const prev = byTicketNo.get(key);
    if (!prev) {
      byTicketNo.set(key, ev);
    } else {
      removedCount++;
      byTicketNo.set(key, pickBetterEvaluationRecord(prev, ev));
    }
  }

  return {
    evaluations: Array.from(byTicketNo.values()),
    removedCount,
  };
}

/**
 * Checks ticketList for duplicate nomorTiket (trimmed, case-insensitive).
 * Removes duplicates so only 1 record per nomorTiket remains.
 * Priority when duplicates exist:
 *   1) Ticket already marked sampled === true and/or matching an active SamplingEvaluation
 *   2) Ticket having an active (non-deleted) samplingId
 *   3) Otherwise the copy with richer metadata / first encountered
 */
export function deduplicateTicketsPrioritizingSampled(
  ticketList: Ticket[],
  evalList: SamplingEvaluation[] = [],
  deletedEvalIds?: Set<string>,
  clearMissingSampled = false
): DeduplicateTicketsResult {
  const evalByNo = new Map<string, SamplingEvaluation>();
  for (const ev of evalList) {
    if (!ev?.id) continue;
    if (deletedEvalIds && deletedEvalIds.has(ev.id)) continue;
    const normNo = normalizeTicketNumberKey(ev.nomorTiket || ev.ticket?.nomorTiket);
    if (!normNo) continue;
    const prev = evalByNo.get(normNo);
    evalByNo.set(normNo, prev ? pickBetterEvaluationRecord(prev, ev) : ev);
  }

  const scoreRawTicketPriority = (raw: Ticket, matchedEval?: SamplingEvaluation): number => {
    let score = 0;
    const hasDeletedId = Boolean(deletedEvalIds && raw.samplingId && deletedEvalIds.has(raw.samplingId));
    if (raw.sampled && !hasDeletedId) score += 10000;
    if (matchedEval && raw.samplingId === matchedEval.id) score += 5000;
    if (raw.samplingId && !hasDeletedId) score += 2000;
    if (matchedEval && !hasDeletedId) score += 100;
    if (raw.interaksi && String(raw.interaksi).trim() !== '') score += 20;
    if (raw.rating !== null && raw.rating !== undefined && Number(raw.rating) >= 1) score += 10;
    if (raw.isiKeluhan && String(raw.isiKeluhan).trim() !== '') score += 5;
    if (raw.isiJawaban && String(raw.isiJawaban).trim() !== '') score += 5;
    return score;
  };

  const uniqueMap = new Map<string, { ticket: Ticket; score: number; count: number }>();
  const orderedKeys: string[] = [];
  let removedCount = 0;
  let duplicateGroupsCount = 0;
  let keptSampledCount = 0;
  let changed = false;

  for (let idx = 0; idx < ticketList.length; idx++) {
    const raw = ticketList[idx];
    if (!raw || typeof raw !== 'object') {
      changed = true;
      continue;
    }
    const cleanNo = String(raw.nomorTiket ?? '').trim();
    const normNo = normalizeTicketNumberKey(cleanNo);
    const key = normNo || `__empty_${idx}`;
    const matchedEval = normNo ? evalByNo.get(normNo) : undefined;
    const rawScore = scoreRawTicketPriority(raw, matchedEval);

    const existing = uniqueMap.get(key);
    if (!existing) {
      uniqueMap.set(key, { ticket: raw, score: rawScore, count: 1 });
      orderedKeys.push(key);
    } else {
      removedCount++;
      changed = true;
      if (existing.count === 1) duplicateGroupsCount++;
      existing.count += 1;

      if (rawScore > existing.score) {
        const mergedWinner: Ticket = {
          ...raw,
          ...((!raw.interaksi || String(raw.interaksi).trim() === '') && existing.ticket.interaksi
            ? { interaksi: existing.ticket.interaksi }
            : {}),
          ...((raw.rating === null || raw.rating === undefined) &&
          existing.ticket.rating !== null &&
          existing.ticket.rating !== undefined
            ? { rating: existing.ticket.rating }
            : {}),
        };
        uniqueMap.set(key, { ticket: mergedWinner, score: rawScore, count: existing.count });
      } else {
        const mergedExisting: Ticket = {
          ...existing.ticket,
          ...((!existing.ticket.interaksi || String(existing.ticket.interaksi).trim() === '') &&
          raw.interaksi
            ? { interaksi: raw.interaksi }
            : {}),
          ...((existing.ticket.rating === null || existing.ticket.rating === undefined) &&
          raw.rating !== null &&
          raw.rating !== undefined
            ? { rating: raw.rating }
            : {}),
        };
        uniqueMap.set(key, { ticket: mergedExisting, score: existing.score, count: existing.count });
      }
    }
  }

  const finalTickets: Ticket[] = orderedKeys.map((k) => {
    const entry = uniqueMap.get(k)!;
    const base = entry.ticket;
    const cleanNo = String(base.nomorTiket ?? '').trim();
    const normNo = normalizeTicketNumberKey(cleanNo);
    const matchedEval = normNo ? evalByNo.get(normNo) : undefined;
    const hasDeletedId = Boolean(deletedEvalIds && base.samplingId && deletedEvalIds.has(base.samplingId));

    let finalTicket = base;
    if (cleanNo !== base.nomorTiket) {
      changed = true;
      finalTicket = { ...finalTicket, nomorTiket: cleanNo };
    }

    if (matchedEval) {
      if (!finalTicket.sampled || finalTicket.samplingId !== matchedEval.id) {
        changed = true;
        finalTicket = { ...finalTicket, sampled: true, samplingId: matchedEval.id };
      }
    } else if (hasDeletedId || (clearMissingSampled && (finalTicket.sampled || finalTicket.samplingId))) {
      changed = true;
      const { samplingId: _removed, ...rest } = finalTicket;
      finalTicket = { ...rest, sampled: false };
    }

    if (entry.count > 1 && finalTicket.sampled) {
      keptSampledCount++;
    }
    return finalTicket;
  });

  return {
    tickets: changed ? finalTickets : ticketList,
    removedCount,
    keptSampledCount,
    duplicateGroupsCount,
    changed,
  };
}
