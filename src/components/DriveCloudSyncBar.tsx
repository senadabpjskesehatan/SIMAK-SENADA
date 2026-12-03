import React, { useState } from 'react';
import {
  Cloud,
  RefreshCw,
  HardDriveUpload,
  CheckCircle2,
  AlertCircle,
  LogOut,
  ExternalLink,
  X,
  Database,
  ClipboardCheck,
  Award,
} from 'lucide-react';
import { useApp } from '../context/AppContext';

export const DriveCloudSyncBar: React.FC = () => {
  const {
    tickets,
    evaluations,
    calibrations,
    sheetConfig,
    isHydratingRemoteSync,
    driveUser,
    driveTokenActive,
    hasPendingDriveSync,
    connectGoogleDrive,
    disconnectGoogleDrive,
    saveCurrentSyncToGoogleDrive,
    syncFromRemoteConfig,
  } = useApp();

  const [isBusy, setIsBusy] = useState(false);
  const [showSaveConfirmModal, setShowSaveConfirmModal] = useState(false);
  const [feedback, setFeedback] = useState<{ success: boolean; message: string } | null>(null);

  const hasAnyData =
    tickets.length > 0 ||
    evaluations.length > 0 ||
    calibrations.length > 0 ||
    Boolean(sheetConfig.driveFileId);

  const handleSignIn = async () => {
    setIsBusy(true);
    setFeedback(null);
    try {
      const res = await connectGoogleDrive();
      setFeedback({ success: res.success, message: res.message });
    } finally {
      setIsBusy(false);
    }
  };

  const handleSignOut = async () => {
    setIsBusy(true);
    try {
      await disconnectGoogleDrive();
      setFeedback({
        success: true,
        message: 'Koneksi akun Google Drive telah diputuskan dari sesi ini.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleRefreshFromDrive = async () => {
    setIsBusy(true);
    setFeedback(null);
    try {
      const res = await syncFromRemoteConfig();
      setFeedback({ success: res.success, message: res.message });
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmSaveToDrive = async () => {
    setIsBusy(true);
    try {
      const res = await saveCurrentSyncToGoogleDrive();
      setShowSaveConfirmModal(false);
      setFeedback({ success: res.success, message: res.message });
    } finally {
      setIsBusy(false);
    }
  };

  const driveFileLabel = sheetConfig.driveFileName || 'senada_cloud_data.json';

  return (
    <>
      <div className="bg-white border-b border-slate-200 px-4 sm:px-6 lg:px-8 py-2.5 shadow-2xs">
        <div className="max-w-7xl mx-auto flex flex-col gap-2">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-bold text-slate-800">
                <Cloud className="w-4 h-4 text-blue-600 shrink-0" />
                Penyimpanan Google Drive:
              </span>

              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-semibold border border-slate-200">
                <Database className="w-3 h-3 text-teal-600" />
                {tickets.length} Tiket
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-semibold border border-slate-200">
                <ClipboardCheck className="w-3 h-3 text-emerald-600" />
                {evaluations.length} Hasil Sampling
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-semibold border border-slate-200">
                <Award className="w-3 h-3 text-indigo-600" />
                {calibrations.length} Kalibrasi
              </span>

              {hasPendingDriveSync ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                  Perubahan belum disimpan ke Drive
                </span>
              ) : sheetConfig.driveFileId ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                  Tersinkron ke Drive
                </span>
              ) : null}

              {sheetConfig.driveWebViewLink && (
                <a
                  href={sheetConfig.driveWebViewLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 font-semibold"
                >
                  {driveFileLabel}
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {sheetConfig.driveFileId && (
                <button
                  type="button"
                  onClick={handleRefreshFromDrive}
                  disabled={isBusy || isHydratingRemoteSync}
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 rounded-lg text-xs font-semibold border border-slate-200 inline-flex items-center gap-1.5 transition cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-teal-700 ${isHydratingRemoteSync ? 'animate-spin' : ''}`} />
                  {isHydratingRemoteSync ? 'Menyegarkan...' : 'Segarkan dari Drive'}
                </button>
              )}

              {!driveTokenActive ? (
                <button
                  type="button"
                  onClick={handleSignIn}
                  disabled={isBusy}
                  className="inline-flex items-center justify-center gap-2 px-3.5 py-1.5 bg-white hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50 text-slate-700 border border-slate-300 rounded-lg text-xs font-semibold shadow-2xs transition cursor-pointer"
                >
                  <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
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
                  <span>{isBusy ? 'Menghubungkan...' : 'Sign in with Google'}</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setShowSaveConfirmModal(true)}
                    disabled={isBusy || !hasAnyData}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-bold shadow-2xs inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 ${
                      hasPendingDriveSync
                        ? 'bg-blue-700 hover:bg-blue-800 text-white'
                        : 'bg-emerald-700 hover:bg-emerald-800 text-white'
                    }`}
                  >
                    <HardDriveUpload className="w-3.5 h-3.5" />
                    Simpan ke Google Drive
                  </button>
                  <span className="text-[11px] text-slate-500 hidden sm:inline">
                    {driveUser?.email || driveUser?.displayName || 'Terhubung'}
                  </span>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    disabled={isBusy}
                    className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition cursor-pointer"
                    title="Putuskan koneksi Google Drive"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Putuskan
                  </button>
                </>
              )}
            </div>
          </div>

          {feedback && (
            <div
              className={`px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                feedback.success
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              <div className="flex items-center gap-2">
                {feedback.success ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                )}
                <span>{feedback.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="p-0.5 rounded hover:bg-black/5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {showSaveConfirmModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl overflow-hidden">
            <div className="bg-blue-800 px-5 py-4 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HardDriveUpload className="w-5 h-5 text-blue-200" />
                <h3 className="text-sm font-bold">Konfirmasi Simpan ke Google Drive</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowSaveConfirmModal(false)}
                disabled={isBusy}
                className="p-1 rounded-lg text-blue-200 hover:text-white hover:bg-blue-700 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-700">
              <p className="leading-relaxed">
                Sistem akan {sheetConfig.driveFileId ? 'memperbarui file' : 'membuat file baru'}{' '}
                <strong className="font-mono text-slate-900">{driveFileLabel}</strong> di Google Drive Anda dengan rincian data berikut:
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
                File disimpan langsung di Google Drive (bukan Firebase) dan dapat diakses oleh user serta perangkat lain untuk pembaruan data bersama.
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowSaveConfirmModal(false)}
                  disabled={isBusy}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleConfirmSaveToDrive}
                  disabled={isBusy}
                  className="px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs inline-flex items-center gap-1.5 transition cursor-pointer"
                >
                  <HardDriveUpload className="w-3.5 h-3.5" />
                  {isBusy ? 'Menyimpan...' : 'Ya, Simpan ke Google Drive'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
