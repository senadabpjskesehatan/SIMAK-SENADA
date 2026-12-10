/**
 * Utility to format Date to Jakarta (WIB, GMT+7) Time
 */
export function formatJakartaTime(date: Date, format: 'datetime' | 'date' = 'datetime'): string {
  const timeMs = date.getTime();
  if (Number.isNaN(timeMs)) return '';

  // Jakarta (WIB) is permanently GMT+7 (UTC+7) with no daylight saving time
  const jakartaDate = new Date(timeMs + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');

  const year = jakartaDate.getUTCFullYear();
  const month = pad(jakartaDate.getUTCMonth() + 1);
  const day = pad(jakartaDate.getUTCDate());

  if (format === 'date') {
    return `${year}-${month}-${day}`;
  }

  const hour = pad(jakartaDate.getUTCHours());
  const minute = pad(jakartaDate.getUTCMinutes());
  const second = pad(jakartaDate.getUTCSeconds());
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

/**
 * Parses YYYY-MM-DD, YYYY-MM-DD HH:mm(:ss), or ISO strings into comparable epoch milliseconds.
 */
export function parseSamplingDateTimeToMs(raw?: string | null): number {
  if (!raw || typeof raw !== 'string') return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;

  // Match YYYY-MM-DD[ T]HH:mm(:ss) as Jakarta time (UTC+7) so it aligns with sampledAtMs
  const dtMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (dtMatch && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    const year = Number(dtMatch[1]);
    const month = Number(dtMatch[2]) - 1;
    const day = Number(dtMatch[3]);
    const hour = dtMatch[4] ? Number(dtMatch[4]) : 0;
    const minute = dtMatch[5] ? Number(dtMatch[5]) : 0;
    const second = dtMatch[6] ? Number(dtMatch[6]) : 0;
    return Date.UTC(year, month, day, hour, minute, second) - 7 * 60 * 60 * 1000;
  }

  const parsed = Date.parse(trimmed);
  return isNaN(parsed) ? 0 : parsed;
}

/**
 * Extracts sortable sampling timestamp (ms) from a SamplingEvaluation.
 */
export function getSamplingTimestampMs(item: {
  sampledAtMs?: number;
  sampledAt?: string;
  tanggalSampling?: string;
  history?: Array<{ timestamp?: string }>;
}): number {
  if (typeof item.sampledAtMs === 'number' && !isNaN(item.sampledAtMs) && item.sampledAtMs > 0) {
    return item.sampledAtMs;
  }
  const candidate = item.sampledAt || item.history?.[0]?.timestamp || item.tanggalSampling || '';
  const tsMs = parseSamplingDateTimeToMs(candidate);
  if (tsMs > 0) return tsMs;
  return parseSamplingDateTimeToMs(item.tanggalSampling || '');
}

/**
 * Formats sampling date and time for display in History Sampling.
 */
export function getSamplingDisplayDateTime(item: {
  sampledAtMs?: number;
  sampledAt?: string;
  tanggalSampling?: string;
  history?: Array<{ timestamp?: string }>;
}): string {
  if (item.sampledAt && item.sampledAt.trim()) {
    return item.sampledAt.trim();
  }
  if (typeof item.sampledAtMs === 'number' && !isNaN(item.sampledAtMs) && item.sampledAtMs > 0) {
    return formatJakartaTime(new Date(item.sampledAtMs), 'datetime');
  }
  const histTs = item.history?.[0]?.timestamp?.trim();
  if (histTs) {
    return histTs.replace('T', ' ').slice(0, 19);
  }
  return item.tanggalSampling || '-';
}

/**
 * Formats sampling date and time with hour and minute only (YYYY-MM-DD HH:mm, GMT+7 / Jakarta time),
 * reflecting the exact timestamp when QA finished sampling.
 */
export function getSamplingDateMinuteDisplay(item: {
  id?: string;
  sampledAtMs?: number;
  sampledAt?: string;
  tanggalSampling?: string;
  history?: Array<{ timestamp?: string }>;
}): string {
  const formatRawToDateMinute = (raw?: string): string | null => {
    if (!raw || !raw.trim()) return null;
    const trimmed = raw.trim();
    // ISO string with timezone offset / Z -> convert explicitly to GMT+7 (Jakarta)
    if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
      const ms = Date.parse(trimmed);
      if (!Number.isNaN(ms)) {
        return formatJakartaTime(new Date(ms), 'datetime').slice(0, 16);
      }
    }
    // Local Jakarta datetime string: YYYY-MM-DD HH:mm(:ss)
    const localMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})(?::\d{2})?$/);
    if (localMatch) {
      return `${localMatch[1]} ${localMatch[2]}`;
    }
    return null;
  };

  // 1. Live QA sampling ID carries the exact Date.now() UTC epoch ms when QA finished sampling
  const idMatch = item.id?.match(/^SMP-(\d{13})(?:$|[-_])/);
  if (idMatch) {
    const idMs = Number(idMatch[1]);
    if (Number.isFinite(idMs) && idMs > 0) {
      return formatJakartaTime(new Date(idMs), 'datetime').slice(0, 16);
    }
  }

  // 2. Explicit epoch millisecond timestamp -> convert to GMT+7 Jakarta time
  if (typeof item.sampledAtMs === 'number' && Number.isFinite(item.sampledAtMs) && item.sampledAtMs > 0) {
    return formatJakartaTime(new Date(item.sampledAtMs), 'datetime').slice(0, 16);
  }

  // 3. String timestamps (sampledAt, history[0], tanggalSampling)
  const fromSampledAt = formatRawToDateMinute(item.sampledAt);
  if (fromSampledAt) return fromSampledAt;

  const fromHistory = formatRawToDateMinute(item.history?.[0]?.timestamp);
  if (fromHistory) return fromHistory;

  const fromTanggal = formatRawToDateMinute(item.tanggalSampling);
  if (fromTanggal) return fromTanggal;

  return item.tanggalSampling || '-';
}

/**
 * Sorts evaluations newest sampling date & time first, oldest last.
 */
export function sortEvaluationsBySamplingDateDesc<
  T extends {
    id?: string;
    sampledAtMs?: number;
    sampledAt?: string;
    tanggalSampling?: string;
    history?: Array<{ timestamp?: string }>;
  }
>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const diff = getSamplingTimestampMs(b) - getSamplingTimestampMs(a);
    if (diff !== 0) return diff;
    const dateDiff = (b.tanggalSampling || '').localeCompare(a.tanggalSampling || '');
    if (dateDiff !== 0) return dateDiff;
    return (b.id || '').localeCompare(a.id || '');
  });
}

/**
 * Checks whether the rebuttal deadline (15th of the following month at 23:59:59 WIB / GMT+7) has passed.
 */
export function isRebuttalDeadlinePassedJakarta(tanggalSamplingStr?: string | null): boolean {
  if (!tanggalSamplingStr) return false;
  const parts = tanggalSamplingStr.trim().split(' ')[0].split('-');
  if (parts.length < 3) return false;
  const year = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10); // 1-12
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return false;
  }
  let targetYear = year;
  let targetMonth = month + 1;
  if (targetMonth > 12) {
    targetMonth = 1;
    targetYear += 1;
  }
  // 15th of targetMonth 23:59:59 Jakarta time (UTC+7)
  const deadlineUtcMs = Date.UTC(targetYear, targetMonth - 1, 15, 23, 59, 59) - 7 * 60 * 60 * 1000;
  return Date.now() > deadlineUtcMs;
}


