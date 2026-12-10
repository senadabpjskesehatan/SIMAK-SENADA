import { CalibrationRecord, SamplingEvaluation } from '../types';
import { isRebuttalDeadlinePassedJakarta } from './dateUtils';

export interface ResetEligibilityResult {
  canReset: boolean;
  reason: string;
  isCalibrated: boolean;
  isRebuttalFinishedOrDecided: boolean;
}

export const getResetSamplingEligibility = (
  item: SamplingEvaluation | null | undefined,
  calibrations: CalibrationRecord[] = []
): ResetEligibilityResult => {
  if (!item) {
    return {
      canReset: false,
      reason: 'Tiket belum disampling',
      isCalibrated: false,
      isRebuttalFinishedOrDecided: false,
    };
  }

  const normalizedTicketNo = String(item.nomorTiket || item.ticket?.nomorTiket || '')
    .trim()
    .toLowerCase();

  // Ketentuan 1: Tiket yang telah dikalibrasi tidak dapat direset
  const isCalibrated =
    Boolean(item.isCalibrated) ||
    Boolean(item.calibrationId) ||
    Boolean(item.calibratedBy) ||
    calibrations.some(
      (c) =>
        c.samplingEvaluationId === item.id ||
        (normalizedTicketNo !== '' &&
          String(c.nomorTiket || '').trim().toLowerCase() === normalizedTicketNo)
    );

  if (isCalibrated) {
    return {
      canReset: false,
      reason: 'Tiket telah dikalibrasi sehingga hasil sampling tidak dapat direset',
      isCalibrated: true,
      isRebuttalFinishedOrDecided: false,
    };
  }

  // Ketentuan 2: Tiket yang telah selesai masa sanggah atau sudah mendapat nilai akhir dari hasil sanggah tidak dapat direset
  const deadlineRef = item.rebuttalBaseDate || item.tanggalSampling;
  const deadlinePassed = isRebuttalDeadlinePassedJakarta(deadlineRef);
  const hasRebuttalDecision =
    item.status === 'KEPUTUSAN_AKHIR' || Boolean(item.keputusanAkhir);
  const isRebuttalFinished = item.status === 'SELESAI_DITERIMA' || deadlinePassed;

  if (hasRebuttalDecision || isRebuttalFinished) {
    return {
      canReset: false,
      reason: hasRebuttalDecision
        ? 'Tiket telah mendapatkan nilai akhir dari hasil sanggah sehingga tidak dapat direset'
        : 'Masa sanggah tiket telah selesai sehingga hasil sampling tidak dapat direset',
      isCalibrated: false,
      isRebuttalFinishedOrDecided: true,
    };
  }

  return {
    canReset: true,
    reason: 'Reset hasil sampling tiket ini (kembali ke belum sampling untuk semua user)',
    isCalibrated: false,
    isRebuttalFinishedOrDecided: false,
  };
};
