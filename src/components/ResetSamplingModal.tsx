import React from 'react';
import { SamplingEvaluation } from '../types';
import { RefreshCw, AlertCircle, X } from 'lucide-react';

interface ResetSamplingModalProps {
  target: SamplingEvaluation | null;
  isResetting: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export const ResetSamplingModal: React.FC<ResetSamplingModalProps> = ({
  target,
  isResetting,
  onClose,
  onConfirm,
}) => {
  if (!target) return null;

  const displayedScore =
    target.keputusanAkhir?.nilaiAkhir ?? target.nilaiFinal ?? target.nilaiAwal;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full border border-slate-200 overflow-hidden">
        <div className="bg-gradient-to-r from-rose-600 to-rose-700 px-5 py-4 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-white/15 flex items-center justify-center">
              <RefreshCw className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-sm">Konfirmasi Reset Hasil Sampling</h3>
              <p className="text-[11px] text-rose-100 font-mono">{target.nomorTiket}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={isResetting}
            onClick={onClose}
            className="text-white/80 hover:text-white p-1 rounded-lg disabled:opacity-50 cursor-pointer"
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
              Tiket <strong className="font-mono">{target.nomorTiket}</strong> milik{' '}
              <strong>{target.ticket?.namaPetugas || '-'}</strong> (nilai saat ini{' '}
              <strong>{displayedScore}</strong>) akan dikembalikan ke status{' '}
              <strong>belum disampling</strong> dan perubahan ini berlaku untuk seluruh user.
            </p>
          </div>

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={isResetting}
              onClick={onClose}
              className="px-4 py-2 border border-slate-300 rounded-lg text-slate-700 font-semibold hover:bg-slate-50 transition disabled:opacity-50 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={isResetting}
              onClick={onConfirm}
              className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg shadow-xs flex items-center gap-1.5 transition disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isResetting ? 'animate-spin' : ''}`} />
              {isResetting ? 'Mereset...' : 'Ya, Reset Hasil Sampling'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
