import React from 'react';
import {
  HardDrive,
  FolderOpen,
  FolderPlus,
  FileJson,
  RefreshCw,
  CloudUpload,
  CloudDownload,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Trash2,
  LogOut,
  ShieldCheck,
  Database,
  Clock,
  Globe,
  Lock,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { GoogleSignInButton } from './GoogleSignInButton';
import { DRIVE_SERVER_FOLDER_NAME, DRIVE_SERVER_FILE_NAMES } from '../services/googleDriveServer';
import { MASTER_DRIVE_EMAIL } from '../firebaseConfig';
import { DriveServerFileName } from '../types';

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const FILE_DESCRIPTIONS: Record<DriveServerFileName, string> = {
  'senada_server_config.json': 'Daftar User, Indikator & Bobot SOP, Konfigurasi Sinkron',
  'senada_tickets.json': 'Master Data Tiket Pelayanan (Tersinkron & Sampled)',
  'senada_evaluations.json': 'Seluruh Hasil Sampling QA, Sanggahan & Nilai Akhir',
  'senada_calibrations.json': 'Rekaman Kalibrasi Mutu Admin & Pusat',
};

export const GoogleDriveServerView: React.FC = () => {
  const {
    currentUser,
    tickets,
    evaluations,
    calibrations,
    users,
    indicators,
    driveUserEmail,
    isDriveTokenReady,
    isDriveBusy,
    driveDiscovery,
    driveServerMeta,
    drivePendingSync,
    driveStatusNotice,
    clearDriveStatusNotice,
    signInGoogleDrive,
    signOutGoogleDrive,
    refreshDriveServerDiscovery,
    loadDataFromGoogleDrive,
    requestCreateDriveServer,
    requestSaveToGoogleDrive,
    requestDeleteDriveServer,
    migrateSamplingFromFirebaseToDrive,
  } = useApp();

  const isAdmin = currentUser?.role === 'admin';
  const activeFolder = driveDiscovery?.folder;
  const effectiveFolderId = activeFolder?.id || driveServerMeta?.folderId;
  const effectiveFolderName = activeFolder?.name || driveServerMeta?.folderName || DRIVE_SERVER_FOLDER_NAME;
  const folderUrl =
    activeFolder?.webViewLink ||
    driveServerMeta?.folderUrl ||
    (effectiveFolderId ? `https://drive.google.com/drive/folders/${effectiveFolderId}` : undefined);

  const fileRecordCounts: Record<DriveServerFileName, number> = {
    'senada_server_config.json': users.length + indicators.length,
    'senada_tickets.json': tickets.length,
    'senada_evaluations.json': evaluations.length,
    'senada_calibrations.json': calibrations.length,
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Header Banner */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="flex items-start gap-3.5">
            <span className="p-2.5 rounded-xl bg-gradient-to-br from-teal-700 to-emerald-600 text-white shadow-xs shrink-0">
              <HardDrive className="w-6 h-6" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-bold text-slate-900">
                  Server Penyimpanan Data Google Drive Terpusat
                </h1>
                <span className="px-2.5 py-0.5 text-[10px] font-bold bg-emerald-100 text-emerald-800 rounded-full">
                  Akun Pusat Tunggal: {MASTER_DRIVE_EMAIL}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1 max-w-3xl leading-relaxed">
                Seluruh data server SENADA disimpan ke Google Drive <strong>{MASTER_DRIVE_EMAIL}</strong> dan disinkronkan secara terpusat melalui server aplikasi. <strong>User lain di perangkat, IP, atau jaringan publik berbeda tidak perlu login/sinkron Gmail lagi</strong> karena otomatis membaca &amp; menyimpan data melalui server aplikasi.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {isDriveTokenReady ? (
              <div className="flex items-center gap-2">
                <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                  <span className="font-semibold truncate max-w-[230px]">
                    {driveUserEmail || MASTER_DRIVE_EMAIL}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={signOutGoogleDrive}
                  disabled={isDriveBusy}
                  className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Putuskan
                </button>
              </div>
            ) : isAdmin ? (
              <GoogleSignInButton
                onClick={signInGoogleDrive}
                loading={isDriveBusy}
                label={`Hubungkan (${MASTER_DRIVE_EMAIL})`}
              />
            ) : (
              <div className="px-3 py-2 rounded-xl bg-teal-50 border border-teal-200 text-teal-900 text-xs font-semibold flex items-center gap-2">
                <Globe className="w-4 h-4 text-teal-700 shrink-0" />
                <span>Sinkron Otomatis Lintas Perangkat (Tanpa Login Gmail)</span>
              </div>
            )}
          </div>
        </div>

        {/* Multi-Device / Cross-IP Explanation Strip */}
        <div className="mt-4 p-3.5 rounded-xl bg-teal-50/70 border border-teal-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-teal-950">
          <div className="flex items-start gap-2.5">
            <Globe className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">Akses Lintas Perangkat, IP, dan Jaringan Publik Aktif: </span>
              <span className="text-teal-800">
                Hanya 1 email pusat (<strong>{MASTER_DRIVE_EMAIL}</strong>) yang dipakai untuk menghubungkan Google Drive. Seluruh petugas, Team Leader, QA, Pimpinan Pusat, dan Admin di jaringan mana pun otomatis menerima data terbaru secara real-time.
              </span>
            </div>
          </div>
        </div>

        {/* Summary Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-100">
          <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
            <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
              <Database className="w-3.5 h-3.5 text-emerald-600" />
              Evaluasi Sampling
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5">
              {evaluations.length.toLocaleString()}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">
              Disimpan di senada_evaluations.json
            </div>
          </div>

          <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
            <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
              <FileJson className="w-3.5 h-3.5 text-teal-600" />
              Data Tiket Aktif
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5">
              {tickets.length.toLocaleString()}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">
              Disimpan di senada_tickets.json
            </div>
          </div>

          <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
            <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-blue-600" />
              Kalibrasi Mutu
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5">
              {calibrations.length.toLocaleString()}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">
              Disimpan di senada_calibrations.json
            </div>
          </div>

          <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
            <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
              <Clock className="w-3.5 h-3.5 text-amber-600" />
              Sinkron Drive Terakhir
            </div>
            <div className="text-xs font-bold text-slate-900 mt-1 truncate">
              {driveServerMeta?.lastSyncedAt || 'Belum disinkronkan'}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">
              {drivePendingSync
                ? 'Ada perubahan baru di server siap dicadangkan ke Drive'
                : driveServerMeta?.folderId
                  ? 'Sinkronisasi server & Drive sudah mutakhir'
                  : 'Menunggu inisialisasi akun pusat'}
            </div>
          </div>
        </div>
      </div>

      {/* Feedback Banner */}
      {driveStatusNotice && (
        <div
          className={`p-4 rounded-2xl border text-xs flex items-center justify-between gap-3 animate-in fade-in duration-150 ${
            driveStatusNotice.success
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {driveStatusNotice.success ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
            )}
            <span className="font-semibold">{driveStatusNotice.message}</span>
          </div>
          <button
            type="button"
            onClick={clearDriveStatusNotice}
            className="text-slate-500 hover:text-slate-800 font-bold px-2 py-1 rounded-lg hover:bg-white/60 transition cursor-pointer"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Pending sync alert (actionable for master operator / admin) */}
      {drivePendingSync && (isAdmin || isDriveTokenReady) && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-950">
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <strong className="block text-sm">Ada Pembaruan Server Siap Disimpan ke Google Drive</strong>
              <span className="text-amber-800">
                Perubahan terbaru dari pengguna/perangkat lain sudah live di server aplikasi. Simpan cadangan terbaru ke folder <strong>{DRIVE_SERVER_FOLDER_NAME}</strong> pada akun pusat <strong>{MASTER_DRIVE_EMAIL}</strong>.
              </span>
            </div>
          </div>
          {isDriveTokenReady ? (
            <button
              type="button"
              onClick={() => requestSaveToGoogleDrive()}
              disabled={isDriveBusy}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition shrink-0 cursor-pointer"
            >
              <CloudUpload className="w-4 h-4" />
              Simpan Perubahan ke Google Drive
            </button>
          ) : (
            <GoogleSignInButton
              onClick={signInGoogleDrive}
              loading={isDriveBusy}
              label={`Masuk (${MASTER_DRIVE_EMAIL})`}
            />
          )}
        </div>
      )}

      {/* Firebase -> Google Drive Migration Card (Admin / Master Operator) */}
      {isAdmin && (
        <div className="bg-gradient-to-r from-slate-900 via-teal-950 to-emerald-950 text-white rounded-2xl p-5 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 text-[10px] font-bold uppercase tracking-wider">
                Migrasi Firebase ke Google Drive
              </span>
              <span className="text-xs font-semibold text-emerald-200">
                {evaluations.length.toLocaleString()} Sampling · {calibrations.length.toLocaleString()} Kalibrasi siap disinkronkan
              </span>
            </div>
            <h3 className="text-sm font-bold text-white">
              Pindahkan Data Sampling yang Masih Ada di Server Firebase ke Google Drive
            </h3>
            <p className="text-[11px] text-slate-300 max-w-2xl leading-relaxed">
              Menarik seluruh data hasil sampling, sanggahan, dan kalibrasi dari Firebase ke server aplikasi, lalu menyimpannya ke folder <code className="font-mono text-emerald-300">{DRIVE_SERVER_FOLDER_NAME}</code> milik <strong>{MASTER_DRIVE_EMAIL}</strong> agar langsung diakses semua user tanpa kuota Firebase.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={migrateSamplingFromFirebaseToDrive}
              disabled={isDriveBusy}
              className="px-4 py-2.5 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 rounded-xl text-xs font-bold shadow-md flex items-center gap-2 transition cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${isDriveBusy ? 'animate-spin' : ''}`} />
              {isDriveBusy ? 'Memproses Migrasi...' : 'Ambil & Pindahkan dari Firebase'}
            </button>
          </div>
        </div>
      )}

      {/* Folder & Server Files Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-2xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2.5">
            <FolderOpen className="w-5 h-5 text-teal-700" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Folder &amp; File Server di Google Drive ({MASTER_DRIVE_EMAIL})
              </h2>
              <p className="text-[11px] text-slate-500">
                Struktur folder <code className="font-mono font-semibold text-teal-700">{effectiveFolderName}</code> berisi 4 file server JSON modular.
              </p>
            </div>
          </div>

          {isDriveTokenReady && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={refreshDriveServerDiscovery}
                disabled={isDriveBusy}
                className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isDriveBusy ? 'animate-spin' : ''}`} />
                Periksa Folder
              </button>

              {!activeFolder ? (
                <button
                  type="button"
                  onClick={requestCreateDriveServer}
                  disabled={isDriveBusy}
                  className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <FolderPlus className="w-4 h-4" />
                  Buat Folder &amp; File Server
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => requestSaveToGoogleDrive()}
                    disabled={isDriveBusy}
                    className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  >
                    <CloudUpload className="w-4 h-4" />
                    Simpan Data ke Google Drive
                  </button>
                  <button
                    type="button"
                    onClick={loadDataFromGoogleDrive}
                    disabled={isDriveBusy}
                    className="px-3.5 py-2 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  >
                    <CloudDownload className="w-4 h-4" />
                    Muat dari Google Drive
                  </button>
                  <button
                    type="button"
                    onClick={requestDeleteDriveServer}
                    disabled={isDriveBusy}
                    className="px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Hapus Folder
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {effectiveFolderId ? (
          <div className="space-y-4">
            {/* Folder Info Bar (Visible across ALL devices & users even without Gmail login) */}
            <div className="bg-gradient-to-r from-teal-900 to-emerald-900 text-white rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-white/15 text-emerald-200">
                    Folder Server Aktif
                  </span>
                  <span className="font-mono font-bold text-sm">{effectiveFolderName}</span>
                  <span className="text-[11px] text-emerald-200">
                    ({driveServerMeta?.accountEmail || driveUserEmail || MASTER_DRIVE_EMAIL})
                  </span>
                </div>
                <div className="text-[11px] text-emerald-100/80 font-mono">
                  Folder ID: {effectiveFolderId}
                </div>
              </div>
              {isDriveTokenReady && folderUrl ? (
                <a
                  href={folderUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 py-2 bg-white/15 hover:bg-white/25 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition shrink-0"
                >
                  Buka Folder di Google Drive
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              ) : (
                <span className="px-3 py-1.5 bg-white/10 text-emerald-100 rounded-xl text-[11px] font-semibold shrink-0">
                  Tersinkron Otomatis ke Semua User
                </span>
              )}
            </div>

            {/* 4 Files Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {DRIVE_SERVER_FILE_NAMES.map((fileName) => {
                const fileMeta = driveDiscovery?.files?.[fileName];
                const summaryMeta = driveServerMeta?.files?.find((f) => f.name === fileName);
                const fileId = fileMeta?.id || summaryMeta?.fileId;
                const sizeBytes = fileMeta?.size ? Number(fileMeta.size) : summaryMeta?.sizeBytes;
                const modified = fileMeta?.modifiedTime || summaryMeta?.modifiedTime;
                const link =
                  fileMeta?.webViewLink ||
                  summaryMeta?.webViewLink ||
                  (fileId ? `https://drive.google.com/file/d/${fileId}/view` : undefined);

                return (
                  <div
                    key={fileName}
                    className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span className="p-2 rounded-lg bg-teal-100 text-teal-800 shrink-0">
                          <FileJson className="w-4 h-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="font-mono text-xs font-bold text-slate-900 truncate">
                            {fileName}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {FILE_DESCRIPTIONS[fileName]}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                          fileId
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {fileId ? 'Tersedia' : 'Belum Dibuat'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/70 text-[11px] text-slate-600">
                      <div className="flex items-center gap-3">
                        <span>
                          Isi: <strong className="text-slate-900">{fileRecordCounts[fileName].toLocaleString()} item</strong>
                        </span>
                        <span>
                          Ukuran: <strong className="text-slate-900">{formatBytes(sizeBytes)}</strong>
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        {modified && (
                          <span className="text-[10px] text-slate-400">
                            {new Date(modified).toLocaleString('id-ID')}
                          </span>
                        )}
                        {isDriveTokenReady && link && (
                          <a
                            href={link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-teal-700 hover:text-teal-900 font-semibold flex items-center gap-1"
                          >
                            Lihat
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : !isDriveTokenReady ? (
          <div className="bg-slate-50 border border-dashed border-slate-300 rounded-2xl p-8 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-teal-100 text-teal-700 flex items-center justify-center mx-auto">
              {isAdmin ? <HardDrive className="w-6 h-6" /> : <Lock className="w-6 h-6" />}
            </div>
            <div className="space-y-1.5 max-w-lg mx-auto">
              <h3 className="text-sm font-bold text-slate-900">
                {isAdmin
                  ? `Hubungkan Akun Google Drive Pusat (${MASTER_DRIVE_EMAIL})`
                  : 'Koneksi Google Drive Dikelola Secara Terpusat'}
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                {isAdmin
                  ? `Masuk menggunakan akun pusat ${MASTER_DRIVE_EMAIL} untuk membuat folder ${DRIVE_SERVER_FOLDER_NAME} atau memuat ulang data ke semua perangkat lintas jaringan.`
                  : `Anda tidak perlu masuk atau menyinkronkan Gmail. Seluruh data di server aplikasi otomatis terhubung dan diperbarui untuk semua pengguna di berbagai IP dan jaringan publik. Koneksi Google Drive hanya dikelola oleh akun pusat ${MASTER_DRIVE_EMAIL}.`}
              </p>
            </div>
            {isAdmin && (
              <div className="flex justify-center">
                <GoogleSignInButton
                  onClick={signInGoogleDrive}
                  loading={isDriveBusy}
                  label={`Masuk Google (${MASTER_DRIVE_EMAIL})`}
                />
              </div>
            )}
          </div>
        ) : (
          <div className="bg-emerald-50/60 border border-emerald-200 rounded-2xl p-6 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-emerald-950">
                Folder Server Belum Dibuat di Google Drive ({MASTER_DRIVE_EMAIL})
              </h3>
              <p className="text-xs text-emerald-800 leading-relaxed max-w-2xl">
                Folder <strong>{DRIVE_SERVER_FOLDER_NAME}</strong> belum ditemukan di Google Drive. Klik tombol di samping untuk membuat folder beserta 4 file server sekaligus menyinkronkan {evaluations.length} hasil sampling, {tickets.length} tiket, dan {calibrations.length} kalibrasi saat ini ke Google Drive.
              </p>
            </div>
            <button
              type="button"
              onClick={requestCreateDriveServer}
              disabled={isDriveBusy}
              className="px-5 py-2.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold shadow-sm flex items-center gap-2 shrink-0 cursor-pointer transition"
            >
              <FolderPlus className="w-4 h-4" />
              Buat Folder &amp; File Server
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
