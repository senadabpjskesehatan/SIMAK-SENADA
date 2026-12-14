import React from 'react';
import { HardDrive, FolderPlus, RefreshCw, Trash2, AlertTriangle, X, FileJson } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { DRIVE_SERVER_FOLDER_NAME, DRIVE_SERVER_FILE_NAMES } from '../services/googleDriveServer';

export const GoogleDriveConfirmModal: React.FC = () => {
  const {
    pendingDriveConfirm,
    isDriveBusy,
    cancelDriveConfirm,
    confirmDriveAction,
    tickets,
    evaluations,
    calibrations,
    users,
    indicators,
  } = useApp();

  if (!pendingDriveConfirm) return null;

  const isDelete = pendingDriveConfirm.type === 'delete_folder';
  const isCreate = pendingDriveConfirm.type === 'create_folder_files';
  const targetFiles =
    pendingDriveConfirm.targetFiles && pendingDriveConfirm.targetFiles.length > 0
      ? pendingDriveConfirm.targetFiles
      : [...DRIVE_SERVER_FILE_NAMES];

  const headerClasses = isDelete
    ? 'bg-rose-900 text-white'
    : isCreate
      ? 'bg-emerald-900 text-white'
      : 'bg-teal-900 text-white';

  const confirmBtnClasses = isDelete
    ? 'bg-rose-700 hover:bg-rose-800 text-white'
    : isCreate
      ? 'bg-emerald-700 hover:bg-emerald-800 text-white'
      : 'bg-teal-700 hover:bg-teal-800 text-white';

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        <div className={`px-5 py-4 flex items-center justify-between ${headerClasses}`}>
          <div className="flex items-center gap-2.5">
            {isDelete ? (
              <AlertTriangle className="w-5 h-5 text-rose-300 shrink-0" />
            ) : isCreate ? (
              <FolderPlus className="w-5 h-5 text-emerald-300 shrink-0" />
            ) : (
              <HardDrive className="w-5 h-5 text-teal-300 shrink-0" />
            )}
            <h3 className="text-sm font-bold">{pendingDriveConfirm.title}</h3>
          </div>
          <button
            type="button"
            onClick={cancelDriveConfirm}
            disabled={isDriveBusy}
            className="p-1 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs text-slate-700">
          <p className="leading-relaxed text-slate-700">{pendingDriveConfirm.description}</p>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Folder Google Drive:</span>
              <strong className="font-mono text-slate-900">{DRIVE_SERVER_FOLDER_NAME}</strong>
            </div>
            <div className="pt-1 border-t border-slate-200/80">
              <span className="text-[11px] font-semibold text-slate-600 block mb-1.5">
                File server yang terdampak ({targetFiles.length} file):
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {targetFiles.map((fileName) => (
                  <div
                    key={fileName}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-mono text-[11px] text-slate-800"
                  >
                    <FileJson className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                    <span className="truncate">{fileName}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {!isDelete && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2">
                <div className="text-[10px] text-emerald-700 font-medium">Evaluasi Sampling</div>
                <div className="text-sm font-bold text-emerald-950">{evaluations.length.toLocaleString()}</div>
              </div>
              <div className="bg-teal-50 border border-teal-200 rounded-xl p-2">
                <div className="text-[10px] text-teal-700 font-medium">Tiket Aktif</div>
                <div className="text-sm font-bold text-teal-950">{tickets.length.toLocaleString()}</div>
              </div>
              <div className="bg-blue-50 border border-blue-200 rounded-xl p-2">
                <div className="text-[10px] text-blue-700 font-medium">Kalibrasi</div>
                <div className="text-sm font-bold text-blue-950">{calibrations.length.toLocaleString()}</div>
              </div>
              <div className="bg-slate-100 border border-slate-200 rounded-xl p-2">
                <div className="text-[10px] text-slate-600 font-medium">User &amp; Indikator</div>
                <div className="text-sm font-bold text-slate-900">
                  {users.length} / {indicators.length}
                </div>
              </div>
            </div>
          )}

          {isDelete && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-[11px] leading-relaxed">
              Folder <strong>{DRIVE_SERVER_FOLDER_NAME}</strong> beserta seluruh 4 file JSON di dalamnya akan dipindahkan ke <strong>Sampah (Trash) Google Drive</strong> Anda. Data yang sedang tampil di aplikasi tidak dihapus, namun sinkronisasi Drive akan dilepas sampai folder server dibuat kembali.
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={cancelDriveConfirm}
              disabled={isDriveBusy}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={confirmDriveAction}
              disabled={isDriveBusy}
              className={`px-4 py-2 rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 ${confirmBtnClasses}`}
            >
              {isDriveBusy ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : isDelete ? (
                <Trash2 className="w-3.5 h-3.5" />
              ) : isCreate ? (
                <FolderPlus className="w-3.5 h-3.5" />
              ) : (
                <HardDrive className="w-3.5 h-3.5" />
              )}
              {isDriveBusy ? 'Memproses...' : pendingDriveConfirm.confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
