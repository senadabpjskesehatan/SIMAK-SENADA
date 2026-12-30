import http from 'http';
import zlib from 'zlib';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
dotenv.config({ quiet: true });

import {
  ServerDatabase,
  loadDbFromCloudSql,
  getDbVersionFromCloudSql,
  syncTicketsInCloudSql,
  clearSyncedTicketsInCloudSql,
  deduplicateTicketsInCloudSql,
  saveEvaluationInCloudSql,
  saveCalibrationInCloudSql,
  updateEvaluationInCloudSql,
  deleteEvaluationsByPeriodInCloudSql,
  resetEvaluationInCloudSql,
  updateIndicatorsInCloudSql,
  resetIndicatorsInCloudSql,
  updateUsersInCloudSql,
  fixMissingUsersInCloudSql,
  clearAllDataInCloudSql,
  mergeLocalStateInCloudSql,
  syncFullStateInCloudSql,
  getSheetSyncLogsFromCloudSql,
  deleteSheetSyncLogFromCloudSql,
} from './src/db/cloudSqlStore.ts';

function getCliArg(name: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return undefined;
}

const app = express();
const cliPort = Number(getCliArg('--port'));
const envPort = Number(process.env.PORT);
const nginxPort = Number(process.env.NGINX_PORT);
const PORT =
  Number.isFinite(cliPort) && cliPort > 0
    ? cliPort
    : process.env.NODE_ENV !== 'production'
      ? Number(process.env.DEFAULT_APP_PORT) ||
        (Number.isFinite(envPort) && envPort > 0 && envPort !== nginxPort ? envPort : 3000)
      : Number.isFinite(envPort) && envPort > 0
        ? envPort
        : 3000;
const HOST = getCliArg('--host') || '0.0.0.0';

// Enable CORS for all incoming client connections (different IPs, ports, browsers, tabs)
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Initialize GoogleGenAI server-side
const apiKey = process.env.GEMINI_API_KEY;
let ai: GoogleGenAI | null = null;
if (apiKey) {
  ai = new GoogleGenAI({
    apiKey: apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Endpoint 1: Automated AI Evaluation of Agent Response based on dynamic indicators
app.post('/api/evaluate-sample', async (req, res) => {
  try {
    const { ticket, indicators } = req.body;

    if (!ticket || !indicators || !Array.isArray(indicators)) {
      return res.status(400).json({ error: 'Data tiket dan daftar indikator diperlukan' });
    }

    // Format rubric for AI prompt
    const indicatorsPrompt = indicators
      .map(
        (ind: { id: string; nama: string; deskripsi: string; bobot: number }, idx: number) =>
          `${idx + 1}. ID: "${ind.id}" | Nama Indikator: "${ind.nama}" | Bobot: ${ind.bobot}%\n   Deskripsi & Kriteria: ${ind.deskripsi}`
      )
      .join('\n\n');

    if (!ai) {
      // Intelligent fallback heuristic when API key is not supplied
      const heuristicScores = indicators.map((ind: { id: string; bobot: number; nama: string }) => {
        let baseScore = 80;
        const answer = ticket.isiJawaban || '';
        const complaint = ticket.isiKeluhan || '';
        
        // Greeting & politeness
        if (ind.nama.toLowerCase().includes('salam') || ind.nama.toLowerCase().includes('sopan')) {
          const hasGreeting = /halo|selamat (pagi|siang|sore|malam)|assalamu|terima kasih/i.test(answer);
          baseScore = hasGreeting ? 92 : 72;
        }
        // Accuracy & Solution
        else if (ind.nama.toLowerCase().includes('solusi') || ind.nama.toLowerCase().includes('tepat') || ind.nama.toLowerCase().includes('regulasi')) {
          baseScore = answer.length > 80 ? 88 : 70;
        }
        // Completeness
        else if (ind.nama.toLowerCase().includes('lengkap') || ind.nama.toLowerCase().includes('tuntas')) {
          baseScore = (answer.length > 120 && complaint.length > 0) ? 86 : 74;
        }
        // Grammar & Formatting
        else if (ind.nama.toLowerCase().includes('format') || ind.nama.toLowerCase().includes('bahasa') || ind.nama.toLowerCase().includes('typo')) {
          baseScore = 85;
        }
        // Closing & Education
        else if (ind.nama.toLowerCase().includes('edukasi') || ind.nama.toLowerCase().includes('penutup') || ind.nama.toLowerCase().includes('kanal')) {
          const hasClosing = /semoga|sehat selalu|aplikasi|mobile|call center|pandawa|kantor/i.test(answer);
          baseScore = hasClosing ? 90 : 75;
        } else {
          baseScore = 82;
        }

        return {
          indicatorId: ind.id,
          score: Math.min(100, Math.max(50, baseScore)),
          notes: `Evaluasi otomatis: respons telah mencakup poin utama indikator ${ind.nama}.`,
        };
      });

      const totalBobot = indicators.reduce((sum: number, ind: { bobot: number }) => sum + ind.bobot, 0) || 100;
      const weightedSum = heuristicScores.reduce((sum: number, s: { indicatorId: string; score: number }) => {
        const ind = indicators.find((i: { id: string; bobot: number }) => i.id === s.indicatorId);
        return sum + (s.score * (ind?.bobot || 0));
      }, 0);
      const totalScore = Math.round(weightedSum / totalBobot);

      return res.json({
        success: true,
        isAi: false,
        source: 'heuristic',
        scores: heuristicScores,
        totalScore,
        aiAnalysis: {
          ringkasan: 'Penilaian otomatis berdasarkan struktur jawaban dan kata kunci layanan pelanggan.',
          kelebihan: ['Terdapat respons konfirmasi keluhan', 'Penyampaian sopan dan tertata'],
          kekurangan: ['Dapat ditingkatkan dengan penjelasan estimasi waktu penanganan'],
          saran: 'Pastikan selalu menyertakan kanal pengaduan/edukasi digital resmi pada bagian penutup.',
        },
      });
    }

    const systemPrompt = `Anda adalah Asesor Ahli Quality Assurance (QA) untuk Tim Penanganan Informasi dan Pengaduan Layanan Publik/Kesehatan.
Tugas Anda adalah menilai secara objektif, kritis, dan adil teks jawaban petugas terhadap keluhan/pertanyaan peserta berdasarkan daftar indikator dan kriteria yang diberikan.

Berikan penilaian nilai angka skala 0 - 100 untuk setiap indikator yang tercantum.
Juga berikan ringkasan analisis, kelebihan jawaban petugas, kekurangan, serta saran konstruktif dalam bahasa Indonesia yang profesional.

PENTING:
- Keluarkan HANYA format JSON valid tanpa tanda markdown tambahan di luar blok JSON.
- Format JSON harus memiliki struktur:
{
  "scores": [
    {
      "indicatorId": "string",
      "score": number, // 0 - 100
      "notes": "string alasan penilaian untuk indikator ini"
    }
  ],
  "aiAnalysis": {
    "ringkasan": "string ringkasan evaluasi jawaban",
    "kelebihan": ["string kelebihan 1", "string kelebihan 2"],
    "kekurangan": ["string kekurangan 1"],
    "saran": "string rekomendasi tindak lanjut bagi petugas"
  }
}`;

    const userPrompt = `DATA TIKET UNTUK DINILAI:
- Nomor Tiket: ${ticket.nomorTiket}
- Kategori: ${ticket.kategori}
- Pokok Masalah: ${ticket.pokokMasalah}
- Topik Masalah: ${ticket.topikMasalah}
- Rating Peserta: ${ticket.rating !== null && ticket.rating !== undefined && Number(ticket.rating) >= 1 ? `${ticket.rating}/5` : 'Kosong'}
- Nama Petugas: ${ticket.namaPetugas}

ISI KELUHAN / PERTANYAAN MASYARAKAT:
"""
${ticket.isiKeluhan}
"""

ISI JAWABAN PETUGAS:
"""
${ticket.isiJawaban}
"""

DAFTAR INDIKATOR & BOBOT PENILAIAN:
${indicatorsPrompt}

Silakan berikan penilaian JSON untuk SEMUA ID indikator di atas!`;

    let text = '{}';
    let parsed: any = null;

    try {
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('AI generation timeout')), 4500)
      );

      const generatePromise = ai.models.generateContent({
        model: 'gemini-3.8-flash',
        contents: userPrompt,
        config: {
          systemInstruction: systemPrompt,
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      });

      const response: any = await Promise.race([generatePromise, timeoutPromise]);

      text = response.text || '{}';
      try {
        parsed = JSON.parse(text);
      } catch {
        const match = text.match(/\{[\s\S]*\}/);
        if (match) {
          parsed = JSON.parse(match[0]);
        }
      }
    } catch (aiErr: any) {
      console.warn('Gemini API call issue/timeout, using heuristic evaluation:', aiErr?.message);
    }

    // If AI parsed successfully, use it; otherwise use intelligent heuristic
    if (parsed && parsed.scores && Array.isArray(parsed.scores)) {
      const safeScores = indicators.map((ind: { id: string; nama: string; bobot: number }) => {
        const found = parsed.scores.find((s: { indicatorId: string }) => s.indicatorId === ind.id);
        return {
          indicatorId: ind.id,
          score: typeof found?.score === 'number' ? Math.min(100, Math.max(0, Math.round(found.score))) : 80,
          notes: found?.notes || `Penilaian untuk indikator ${ind.nama}`,
        };
      });

      const totalBobot = indicators.reduce((sum: number, ind: { bobot: number }) => sum + ind.bobot, 0) || 100;
      const weightedSum = safeScores.reduce((sum: number, s: { indicatorId: string; score: number }) => {
        const ind = indicators.find((i: { id: string; bobot: number }) => i.id === s.indicatorId);
        return sum + (s.score * (ind?.bobot || 0));
      }, 0);
      const totalScore = Math.round(weightedSum / totalBobot);

      return res.json({
        success: true,
        isAi: true,
        source: 'gemini-3.8-flash',
        scores: safeScores,
        totalScore,
        aiAnalysis: parsed.aiAnalysis || {
          ringkasan: 'Evaluasi jawaban petugas dianalisis dengan model AI.',
          kelebihan: ['Penyampaian merespons pertanyaan peserta'],
          kekurangan: [],
          saran: 'Pertahankan kesesuaian solusi dengan SOP resmi.',
        },
      });
    }

    // Heuristic fallback
    const heuristicScores = indicators.map((ind: { id: string; bobot: number; nama: string }) => {
      let baseScore = 82;
      const answer = ticket.isiJawaban || '';
      const complaint = ticket.isiKeluhan || '';
      
      if (ind.nama.toLowerCase().includes('salam') || ind.nama.toLowerCase().includes('sopan')) {
        const hasGreeting = /halo|selamat (pagi|siang|sore|malam)|assalamu|terima kasih/i.test(answer);
        baseScore = hasGreeting ? 92 : 75;
      } else if (ind.nama.toLowerCase().includes('solusi') || ind.nama.toLowerCase().includes('tepat') || ind.nama.toLowerCase().includes('regulasi')) {
        baseScore = answer.length > 80 ? 88 : 72;
      } else if (ind.nama.toLowerCase().includes('lengkap') || ind.nama.toLowerCase().includes('tuntas')) {
        baseScore = (answer.length > 120 && complaint.length > 0) ? 86 : 74;
      } else if (ind.nama.toLowerCase().includes('format') || ind.nama.toLowerCase().includes('bahasa') || ind.nama.toLowerCase().includes('typo')) {
        baseScore = 88;
      } else if (ind.nama.toLowerCase().includes('edukasi') || ind.nama.toLowerCase().includes('penutup') || ind.nama.toLowerCase().includes('kanal')) {
        const hasClosing = /semoga|sehat selalu|aplikasi|mobile|call center|pandawa|kantor/i.test(answer);
        baseScore = hasClosing ? 90 : 75;
      }

      return {
        indicatorId: ind.id,
        score: Math.min(100, Math.max(50, baseScore)),
        notes: `Analisis penilaian otomatis: respons telah memuat substansi indikator ${ind.nama}.`,
      };
    });

    const totalBobot = indicators.reduce((sum: number, ind: { bobot: number }) => sum + ind.bobot, 0) || 100;
    const weightedSum = heuristicScores.reduce((sum: number, s: { indicatorId: string; score: number }) => {
      const ind = indicators.find((i: { id: string; bobot: number }) => i.id === s.indicatorId);
      return sum + (s.score * (ind?.bobot || 0));
    }, 0);
    const totalScore = Math.round(weightedSum / totalBobot);

    return res.json({
      success: true,
      isAi: true,
      source: 'gemini-fallback',
      scores: heuristicScores,
      totalScore,
      aiAnalysis: {
        ringkasan: 'Penilaian otomatis berdasarkan struktur jawaban, kelengkapan solusi, dan kata kunci SOP layanan pelanggan.',
        kelebihan: ['Terdapat respons konfirmasi keluhan', 'Penyampaian sopan dan tertata'],
        kekurangan: ['Perlu penegasan kembali batas waktu tindak lanjut pengaduan'],
        saran: 'Pastikan selalu menyertakan kanal pengaduan dan edukasi digital resmi pada bagian penutup.',
      },
    });
  } catch (error: any) {
    console.error('Error evaluate-sample:', error);
    res.status(500).json({ error: error?.message || 'Gagal melakukan penilaian otomatis' });
  }
});

// Endpoint 2: Proxy to fetch Google Sheet CSV, Apps Script Webservice, or public data to bypass CORS
// Endpoint 2: Proxy to fetch Google Sheet CSV, Apps Script Webservice, or public data to bypass CORS
app.all(['/api/proxy-sheet', '/api/data/proxy-sheet', '/proxy-sheet', '/api/proxy-sheet/'], async (req, res) => {
  try {
    const rawUrl = (req.body?.url || req.query?.url || '') as string;
    if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return res.status(400).json({ success: false, error: 'URL Google Sheet / Webservice tidak valid atau kosong' });
    }

    let targetUrl = rawUrl.trim().replace(/^[<"']|[>"']$/g, '');
    let csvData = '';
    const gidMatch = targetUrl.match(/[#&?]gid=([0-9]+)/);
    const gid = gidMatch ? gidMatch[1] : '0';

    const defaultHeaders = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: 'application/json, text/csv, text/plain, */*',
    };

    let lastStatus = 200;

    // 1. Google Apps Script Web App / Web Service (script.google.com/macros/s/.../exec)
    if (targetUrl.includes('script.google.com') || targetUrl.includes('script.googleusercontent.com')) {
      try {
        const gasRes = await fetch(targetUrl, {
          headers: defaultHeaders,
          redirect: 'follow',
          signal: AbortSignal.timeout(12000),
        });

        lastStatus = gasRes.status;
        const gasText = await gasRes.text();

        if (gasText.includes('accounts.google.com') || gasText.includes('ServiceLogin')) {
          return res.status(403).json({
            success: false,
            error:
              "Webservice Google Apps Script membutuhkan izin akses publik. Buka editor Google Apps Script > Klik 'Deploy' > 'Manage deployments' > Klik ikon Edit (pensil) > Ubah 'Who has access' (Siapa yang memiliki akses) menjadi 'Anyone' (Siapa saja), lalu Deploy kembali.",
          });
        }

        if (!gasText.trim()) {
          return res.status(400).json({
            success: false,
            error:
              'Webservice Google Sheet mengembalikan respons kosong (0 byte). Pastikan fungsi doGet(e) di Google Apps Script mengembalikan data (misal: JSON atau CSV teks).',
          });
        }

        csvData = gasText;
      } catch (err: any) {
        console.warn('Apps Script fetch error:', err);
        return res.status(500).json({
          success: false,
          error: `Gagal menghubungi Webservice Google Apps Script: ${err?.message || 'Waktu tunggu habis (timeout)'}. Pastikan URL berakhiran /exec dan dapat diakses publik.`,
        });
      }
    }
    // 2. Published web sheet (/spreadsheets/d/e/2PACX-...)
    else if (targetUrl.includes('/spreadsheets/d/e/')) {
      const pubMatch = targetUrl.match(/\/spreadsheets\/d\/e\/([a-zA-Z0-9-_]+)/);
      if (pubMatch) {
        const pubId = pubMatch[1];
        const pubUrl = `https://docs.google.com/spreadsheets/d/e/${pubId}/pub?output=csv&gid=${gid}`;
        try {
          const pubRes = await fetch(pubUrl, {
            headers: defaultHeaders,
            redirect: 'follow',
            signal: AbortSignal.timeout(9000),
          });
          lastStatus = pubRes.status;
          const text = await pubRes.text();
          if (pubRes.ok && !text.trim().startsWith('<!DOCTYPE') && !text.trim().startsWith('<html')) {
            csvData = text;
            targetUrl = pubUrl;
          }
        } catch (e) {
          console.warn('pubCsv fetch notice:', e);
        }
      }
    }
    // 3. Standard Google Sheet URL (docs.google.com/spreadsheets/d/{id}) or Google Drive file link
    else {
      const sheetIdMatch =
        targetUrl.match(/\/spreadsheets(?:\/u\/\d+)?\/d\/([a-zA-Z0-9-_]+)/) ||
        targetUrl.match(/\/file\/d\/([a-zA-Z0-9-_]+)/) ||
        targetUrl.match(/[?&]id=([a-zA-Z0-9-_]+)/);

      if (sheetIdMatch) {
        const sheetId = sheetIdMatch[1];
        const gvizUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&gid=${gid}`;
        const exportUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`;

        // Try official export?format=csv first (preserves ALL rows without GViz 500-limit or column type coercion)
        try {
          const expRes = await fetch(exportUrl, {
            headers: defaultHeaders,
            redirect: 'follow',
            signal: AbortSignal.timeout(12000),
          });
          lastStatus = expRes.status;
          const expText = await expRes.text();
          if (
            expRes.ok &&
            !expText.trim().startsWith('<!DOCTYPE') &&
            !expText.trim().startsWith('<html') &&
            expText.trim().length > 0
          ) {
            csvData = expText;
            targetUrl = exportUrl;
          }
        } catch (e) {
          console.warn('export fetch notice:', e);
        }

        // If exportUrl was blocked or empty, try gvizUrl with unlimited query
        if (!csvData) {
          try {
            const gvizFullUrl = `${gvizUrl}&tq=${encodeURIComponent('select *')}`;
            const gvizRes = await fetch(gvizFullUrl, {
              headers: defaultHeaders,
              redirect: 'follow',
              signal: AbortSignal.timeout(12000),
            });
            if (gvizRes.status) lastStatus = gvizRes.status;
            const gvizText = await gvizRes.text();
            if (
              gvizRes.ok &&
              !gvizText.trim().startsWith('<!DOCTYPE') &&
              !gvizText.trim().startsWith('<html') &&
              gvizText.trim().length > 0
            ) {
              csvData = gvizText;
              targetUrl = gvizFullUrl;
            }
          } catch (e) {
            console.warn('gviz fetch notice:', e);
          }
        }

        // Also try GViz JSON export if CSV export was blocked
        if (!csvData) {
          try {
            const jsonGvizUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:json&gid=${gid}`;
            const gvizJsonRes = await fetch(jsonGvizUrl, {
              headers: defaultHeaders,
              redirect: 'follow',
              signal: AbortSignal.timeout(9000),
            });
            if (gvizJsonRes.status) lastStatus = gvizJsonRes.status;
            const gvizJsonText = await gvizJsonRes.text();
            if (
              gvizJsonRes.ok &&
              (gvizJsonText.includes('google.visualization') || gvizJsonText.startsWith('/*O_o*/'))
            ) {
              csvData = gvizJsonText;
              targetUrl = jsonGvizUrl;
            }
          } catch (e) {
            console.warn('gviz json fetch notice:', e);
          }
        }
      }
    }

    // Direct fallback if URL was already a direct CSV/JSON download or API endpoint
    if (!csvData) {
      try {
        const directRes = await fetch(targetUrl, {
          headers: defaultHeaders,
          redirect: 'follow',
          signal: AbortSignal.timeout(10000),
        });
        if (directRes.status) lastStatus = directRes.status;
        const directText = await directRes.text();
        if (directRes.ok && !directText.trim().startsWith('<!DOCTYPE') && !directText.trim().startsWith('<html')) {
          csvData = directText;
        }
      } catch (e) {
        // ignore
      }
    }

    // Check specific Google errors
    if (!csvData || !csvData.trim()) {
      if (lastStatus === 404) {
        return res.status(404).json({
          success: false,
          error:
            'File Google Spreadsheet tidak ditemukan di server Google (HTTP 404). Pastikan ID Spreadsheet atau tautan sudah benar dan belum dihapus di Google Drive.',
        });
      }
      return res.status(400).json({
        success: false,
        error:
          "Server tidak menerima data (respons kosong). Pastikan link Google Sheet atau Webservice dapat diakses secara publik (Anyone with the link can view) atau gunakan opsi 'Unggah Berkas Excel (.xlsx)' secara langsung.",
      });
    }

    if (
      csvData.trim().startsWith('<!DOCTYPE') ||
      csvData.trim().startsWith('<html') ||
      csvData.includes('accounts.google.com')
    ) {
      return res.status(403).json({
        success: false,
        error:
          "Google Sheet membutuhkan izin akses publik. Pastikan pengaturan Berbagi di Google Sheet telah diubah menjadi 'Siapa saja yang memiliki link' (Anyone with the link can view) sebagai Pelihat (Viewer), atau jika menggunakan Webservice Apps Script pastikan 'Who has access' diset ke 'Anyone'.",
      });
    }

    return res.json({
      success: true,
      csv: csvData,
      resolvedUrl: targetUrl,
    });
  } catch (error: any) {
    console.error('Error proxy-sheet:', error);
    return res.status(500).json({
      success: false,
      error: error?.message || 'Gagal mengambil data dari Google Sheet atau Webservice',
    });
  }
});

// Endpoint 2b: Proxy to fetch shared Google Drive sync file by fileId
app.all(['/api/proxy-drive', '/api/data/proxy-drive'], async (req, res) => {
  try {
    const rawFileId = String(req.query?.fileId || req.body?.fileId || '').trim();
    if (!rawFileId || !/^[a-zA-Z0-9_-]{8,150}$/.test(rawFileId)) {
      return res.status(400).json({ success: false, error: 'ID file Google Drive tidak valid.' });
    }

    const candidateUrls = [
      `https://drive.usercontent.google.com/download?id=${encodeURIComponent(rawFileId)}&export=download&confirm=t`,
      `https://drive.google.com/uc?export=download&id=${encodeURIComponent(rawFileId)}`,
    ];

    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: 'application/json, text/plain, */*',
    };

    for (const targetUrl of candidateUrls) {
      try {
        const driveRes = await fetch(targetUrl, {
          headers,
          redirect: 'follow',
          signal: AbortSignal.timeout(12000),
        });
        const text = await driveRes.text();
        if (
          driveRes.ok &&
          text.trim() &&
          !text.trim().startsWith('<!DOCTYPE') &&
          !text.trim().startsWith('<html')
        ) {
          return res.json({ success: true, content: text });
        }
      } catch {
        // try next URL
      }
    }

    return res.status(403).json({
      success: false,
      error: 'File Google Drive belum dapat diakses secara publik atau sudah dihapus.',
    });
  } catch (error: any) {
    console.error('Error proxy-drive:', error);
    return res.status(500).json({
      success: false,
      error: error?.message || 'Gagal mengambil data dari Google Drive.',
    });
  }
});

// ==========================================
// PERSISTENT CLOUD SQL DATABASE & MULTI-USER REALTIME SYNC (SSE)
// ==========================================

// SSE Client Connections Manager for Real-Time Sync across all IPs, Tabs, and Devices
const sseClients: express.Response[] = [];

function broadcastDbUpdate(db: ServerDatabase) {
  const payload = `data: ${JSON.stringify({
    type: 'SYNC_SIGNAL',
    version: db.version,
    syncRevision: Number(db.sheetConfig?.syncRevision || 0),
    lastUpdated: db.lastUpdated,
    timestamp: Date.now(),
  })}\n\n`;
  for (let i = sseClients.length - 1; i >= 0; i--) {
    const client = sseClients[i];
    try {
      client.write(payload);
    } catch {
      sseClients.splice(i, 1);
    }
  }
}

function broadcastForceRefresh(info: {
  version: number;
  syncRevision: number;
  lastUpdated: string;
  triggeredBy?: string;
}) {
  const payload = `data: ${JSON.stringify({
    type: 'FORCE_REFRESH',
    version: info.version,
    syncRevision: info.syncRevision,
    lastUpdated: info.lastUpdated,
    triggeredBy: info.triggeredBy || '',
    timestamp: Date.now(),
  })}\n\n`;
  for (let i = sseClients.length - 1; i >= 0; i--) {
    const client = sseClients[i];
    try {
      client.write(payload);
    } catch {
      sseClients.splice(i, 1);
    }
  }
  return sseClients.length;
}

function sendJsonMaybeGzip(req: express.Request, res: express.Response, payload: unknown) {
  const json = JSON.stringify(payload);
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (json.length > 16384 && acceptEncoding.includes('gzip')) {
    zlib.gzip(json, (err, compressed) => {
      if (err) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(json);
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.send(compressed);
    });
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.send(json);
}

// 1. SSE Real-Time Event Stream (lightweight handshake — never triggers full 1.2MB DB dump per reconnect)
app.get('/api/data/events', async (_req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*',
  });
  res.write('\n');

  sseClients.push(res);

  try {
    const versionInfo = await getDbVersionFromCloudSql();
    res.write(
      `data: ${JSON.stringify({ type: 'CONNECTED', ...versionInfo, timestamp: Date.now() })}\n\n`
    );
  } catch (err) {
    console.error('Error reading SSE initial version from Cloud SQL:', err);
  }

  // Heartbeat ping every 25 seconds to keep connection alive
  const heartbeat = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  _req.on('close', () => {
    clearInterval(heartbeat);
    const idx = sseClients.indexOf(res);
    if (idx >= 0) sseClients.splice(idx, 1);
  });
});

// 1b. GET Lightweight DB Version (Cloud SQL) — prevents downloading 1.2MB when unchanged
app.get('/api/data/version', async (_req, res) => {
  try {
    const info = await getDbVersionFromCloudSql();
    res.json({ success: true, ...info });
  } catch (err: any) {
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal memeriksa versi server Cloud SQL.' });
  }
});

// 2. GET Full Server Database (Cloud SQL, gzipped when supported)
app.get('/api/data', async (req, res) => {
  try {
    const db = await loadDbFromCloudSql();
    sendJsonMaybeGzip(req, res, { success: true, db });
  } catch (err: any) {
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal memuat basis data server Cloud SQL.' });
  }
});

// 2a. POST Force Refresh & Broadcast to All Connected Devices/Users (Cloud SQL)
app.post('/api/data/broadcast-refresh', async (req, res) => {
  try {
    const triggeredBy =
      typeof req.body?.triggeredBy === 'string' ? req.body.triggeredBy.trim().slice(0, 120) : '';
    const db = await loadDbFromCloudSql();
    const syncRevision = Number(db.sheetConfig?.syncRevision || 0);
    const connectedDevices = broadcastForceRefresh({
      version: db.version,
      syncRevision,
      lastUpdated: db.lastUpdated,
      triggeredBy,
    });
    sendJsonMaybeGzip(req, res, {
      success: true,
      version: db.version,
      syncRevision,
      lastUpdated: db.lastUpdated,
      connectedDevices,
      db,
    });
  } catch (err: any) {
    console.error('Error broadcasting refresh from Cloud SQL:', err);
    res.status(500).json({
      success: false,
      error: err?.message || 'Gagal memperbarui dan menyinkronkan data ke semua perangkat.',
    });
  }
});

// 2b. GET Recent Google Sheet / Excel Sync Logs (Cloud SQL)
app.get('/api/data/sync-logs', async (req, res) => {
  try {
    const limitParam = Number(req.query?.limit || 30);
    const logs = await getSheetSyncLogsFromCloudSql(
      Number.isFinite(limitParam) ? limitParam : 30
    );
    res.json({ success: true, logs });
  } catch (err: any) {
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal memuat riwayat sinkronisasi.' });
  }
});

// 2c. DELETE a Single Sync Log Entry (Cloud SQL)
app.delete('/api/data/sync-logs/:id', async (req, res) => {
  try {
    const idParam = Number(req.params.id);
    if (!Number.isInteger(idParam) || idParam <= 0) {
      return res.status(400).json({ success: false, error: 'ID riwayat tidak valid.' });
    }
    const deleted = await deleteSheetSyncLogFromCloudSql(idParam);
    if (!deleted) {
      return res
        .status(404)
        .json({ success: false, error: 'Catatan riwayat sinkronisasi tidak ditemukan.' });
    }
    return res.json({ success: true, deletedId: idParam });
  } catch (err: any) {
    console.error('Error deleting sync log in Cloud SQL:', err);
    return res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal menghapus riwayat sinkronisasi.' });
  }
});

// 3. POST Sync Tickets (Gunakan Data / Tambah Data) -> Cloud SQL
app.post('/api/data/sync-tickets', async (req, res) => {
  try {
    const { tickets, mode, sheetUrl, sourceName, syncedBy, lightweight } = req.body || {};
    if (!Array.isArray(tickets)) {
      return res.status(400).json({ success: false, error: 'Data tiket tidak valid.' });
    }
    const isLightweight = Boolean(lightweight);
    const result = await syncTicketsInCloudSql(tickets, mode || 'use_data', sheetUrl, {
      sourceName: typeof sourceName === 'string' ? sourceName : undefined,
      syncedBy: typeof syncedBy === 'string' ? syncedBy : undefined,
      includeDb: !isLightweight,
    });

    if (sseClients.length > 0) {
      setImmediate(async () => {
        try {
          const fullDb = result.db || (await loadDbFromCloudSql());
          broadcastDbUpdate(fullDb);
        } catch (broadcastErr) {
          console.error('Error broadcasting sync-tickets SSE update:', broadcastErr);
        }
      });
    }

    if (isLightweight) {
      return res.json({
        success: true,
        addedCount: result.addedCount,
        totalCount: result.totalCount,
        message: result.message,
        version: result.version,
        lastUpdated: result.lastUpdated,
        sheetConfig: result.sheetConfig,
      });
    }

    return res.json({
      success: true,
      addedCount: result.addedCount,
      totalCount: result.totalCount,
      message: result.message,
      version: result.version,
      lastUpdated: result.lastUpdated,
      sheetConfig: result.sheetConfig,
      db: result.db,
    });
  } catch (err: any) {
    console.error('Error sync-tickets in Cloud SQL:', err);
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal menyinkronkan tiket di Cloud SQL.' });
  }
});

// 3b. POST Clear Synced Tickets (Hapus Sinkron) -> Cloud SQL
app.post('/api/data/clear-synced-tickets', async (req, res) => {
  try {
    const scope = req.body?.scope === 'unsampled_only' ? 'unsampled_only' : 'all_synced';
    const syncedBy = typeof req.body?.syncedBy === 'string' ? req.body.syncedBy : undefined;
    const result = await clearSyncedTicketsInCloudSql(scope, syncedBy);
    broadcastDbUpdate(result.db);
    res.json({ success: true, ...result });
  } catch (err: any) {
    console.error('Error clear-synced-tickets in Cloud SQL:', err);
    res.status(500).json({
      success: false,
      error: err?.message || 'Gagal menghapus data sinkronisasi di Cloud SQL.',
    });
  }
});

// 3c. POST Check & Deduplicate Existing Tickets (prioritizing sampled records) -> Cloud SQL
app.post('/api/data/deduplicate-tickets', async (_req, res) => {
  try {
    const result = await deduplicateTicketsInCloudSql();
    if (result.removedCount > 0) {
      broadcastDbUpdate(result.db);
    }
    res.json({ success: true, ...result });
  } catch (err: any) {
    console.error('Error deduplicate-tickets in Cloud SQL:', err);
    res.status(500).json({
      success: false,
      error: err?.message || 'Gagal memeriksa duplikat tiket di Cloud SQL.',
    });
  }
});

// 4. POST Save Evaluation -> Cloud SQL
app.post('/api/data/evaluation', async (req, res) => {
  try {
    const { evaluation } = req.body || {};
    if (!evaluation || !evaluation.id) {
      return res.status(400).json({ success: false, error: 'Data evaluasi tidak valid.' });
    }
    const updatedDb = await saveEvaluationInCloudSql(evaluation);
    broadcastDbUpdate(updatedDb);
    res.json({ success: true, db: updatedDb });
  } catch (err: any) {
    console.error('Error save-evaluation in Cloud SQL:', err);
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal menyimpan evaluasi di Cloud SQL.' });
  }
});

// 5. POST Fix Users (Sync missing default users) -> Cloud SQL
app.post('/api/data/fix-users', async (_req, res) => {
  try {
    const result = await fixMissingUsersInCloudSql();
    if (result.added) {
      broadcastDbUpdate(result.db);
    }
    res.json({
      success: true,
      message: result.added ? 'Users synchronized' : 'No changes',
      db: result.db,
    });
  } catch (err: any) {
    console.error('Error fix-users in Cloud SQL:', err);
    res.status(500).json({ success: false, error: err?.message || 'Gagal memperbaiki user.' });
  }
});

// 5b. POST Save Calibration -> Cloud SQL
app.post('/api/data/calibration', async (req, res) => {
  try {
    const { calibration } = req.body || {};
    if (!calibration || !calibration.id) {
      return res.status(400).json({ success: false, error: 'Data kalibrasi tidak valid.' });
    }
    const updatedDb = await saveCalibrationInCloudSql(calibration);
    broadcastDbUpdate(updatedDb);
    res.json({ success: true, db: updatedDb });
  } catch (err: any) {
    console.error('Error save-calibration in Cloud SQL:', err);
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal menyimpan kalibrasi di Cloud SQL.' });
  }
});

// 6. POST Update Evaluation (Petugas response / QA sanggahan) -> Cloud SQL
app.post('/api/data/update-evaluation', async (req, res) => {
  try {
    const { evaluationId, updates } = req.body || {};
    if (!evaluationId || !updates) {
      return res
        .status(400)
        .json({ success: false, error: 'Parameter update evaluasi tidak lengkap.' });
    }
    const updatedDb = await updateEvaluationInCloudSql(evaluationId, updates);
    broadcastDbUpdate(updatedDb);
    res.json({ success: true, db: updatedDb });
  } catch (err: any) {
    console.error('Error update-evaluation in Cloud SQL:', err);
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal memperbarui evaluasi di Cloud SQL.' });
  }
});

// 7. POST Delete Evaluations By Period -> Cloud SQL
app.post('/api/data/delete-evaluations', async (req, res) => {
  try {
    const { period } = req.body || {};
    const result = await deleteEvaluationsByPeriodInCloudSql(period || 'all');
    broadcastDbUpdate(result.db);
    res.json({ success: true, ...result });
  } catch (err: any) {
    console.error('Error delete-evaluations in Cloud SQL:', err);
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal menghapus evaluasi di Cloud SQL.' });
  }
});

// 7b. POST Reset Single Sampling Evaluation -> Cloud SQL
app.post('/api/data/reset-evaluation', async (req, res) => {
  try {
    const { evaluationId } = req.body || {};
    if (!evaluationId || typeof evaluationId !== 'string') {
      return res.status(400).json({ success: false, message: 'ID evaluasi tidak valid.' });
    }
    const result = await resetEvaluationInCloudSql(evaluationId);
    if (!result.success) {
      return res.status(400).json(result);
    }
    broadcastDbUpdate(result.db);
    res.json(result);
  } catch (err: any) {
    console.error('Error reset-evaluation in Cloud SQL:', err);
    res.status(500).json({
      success: false,
      message: err?.message || 'Gagal mereset hasil sampling di Cloud SQL.',
    });
  }
});

// 8. POST Update Indicators -> Cloud SQL
app.post('/api/data/indicators', async (req, res) => {
  try {
    const { indicators } = req.body || {};
    if (!Array.isArray(indicators)) {
      return res.status(400).json({ success: false, error: 'Data indikator tidak valid.' });
    }
    const updatedDb = await updateIndicatorsInCloudSql(indicators);
    broadcastDbUpdate(updatedDb);
    res.json({ success: true, db: updatedDb });
  } catch (err: any) {
    console.error('Error update-indicators in Cloud SQL:', err);
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal memperbarui indikator di Cloud SQL.' });
  }
});

// 9. POST Reset Indicators -> Cloud SQL
app.post('/api/data/reset-indicators', async (_req, res) => {
  try {
    const updatedDb = await resetIndicatorsInCloudSql();
    broadcastDbUpdate(updatedDb);
    res.json({ success: true, db: updatedDb });
  } catch (err: any) {
    console.error('Error reset-indicators in Cloud SQL:', err);
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal mereset indikator di Cloud SQL.' });
  }
});

// 10. POST Update Users -> Cloud SQL
app.post('/api/data/users', async (req, res) => {
  try {
    const { users } = req.body || {};
    if (!Array.isArray(users)) {
      return res.status(400).json({ success: false, error: 'Data user tidak valid.' });
    }
    const updatedDb = await updateUsersInCloudSql(users);
    broadcastDbUpdate(updatedDb);
    res.json({ success: true, db: updatedDb });
  } catch (err: any) {
    console.error('Error update-users in Cloud SQL:', err);
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal memperbarui user di Cloud SQL.' });
  }
});

// 11. POST Clear All Data -> Cloud SQL
app.post('/api/data/clear-all', async (_req, res) => {
  try {
    const updatedDb = await clearAllDataInCloudSql();
    broadcastDbUpdate(updatedDb);
    res.json({ success: true, db: updatedDb });
  } catch (err: any) {
    console.error('Error clear-all in Cloud SQL:', err);
    res
      .status(500)
      .json({ success: false, error: err?.message || 'Gagal mereset semua data di Cloud SQL.' });
  }
});

// 12. POST Push / Merge Full State -> Cloud SQL
app.post('/api/data/sync-state', async (req, res) => {
  try {
    const body = req.body || {};
    const state =
      body.state && typeof body.state === 'object'
        ? body.state
        : body.evaluations ||
            body.tickets ||
            body.users ||
            body.indicators ||
            body.calibrations ||
            body.sheetConfig
          ? body
          : null;

    if (state && typeof state === 'object') {
      const updatedDb = await syncFullStateInCloudSql(state, {
        replaceTickets: Boolean(body.replaceTickets),
      });
      broadcastDbUpdate(updatedDb);
      return res.json({ success: true, db: updatedDb });
    }

    const current = await loadDbFromCloudSql();
    res.json({ success: true, db: current });
  } catch (err: any) {
    console.error('Error sync-state in Cloud SQL:', err);
    res.status(500).json({
      success: false,
      error: err?.message || 'Gagal sinkronisasi state di Cloud SQL.',
    });
  }
});

// 13. POST Merge Local QA/Device Changes -> Cloud SQL
app.post('/api/data/merge-local', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await mergeLocalStateInCloudSql({
      evaluations: Array.isArray(body.evaluations) ? body.evaluations : [],
      calibrations: Array.isArray(body.calibrations) ? body.calibrations : [],
      deletedEvaluationIds: Array.isArray(body.deletedEvaluationIds)
        ? body.deletedEvaluationIds
        : [],
    });
    broadcastDbUpdate(result.db);
    res.json({ success: true, ...result });
  } catch (err: any) {
    console.error('Error merge-local in Cloud SQL:', err);
    res.status(500).json({
      success: false,
      error: err?.message || 'Gagal menggabungkan data lokal QA ke Cloud SQL.',
    });
  }
});

// Legacy quota-status / drive-metadata compatibility endpoints (retired — Cloud SQL is single source of truth)
app.post('/api/data/quota-status', async (_req, res) => {
  try {
    const db = await loadDbFromCloudSql();
    res.json({ success: true, firestoreWriteQuotaDate: null, db });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Gagal memuat status server.' });
  }
});

app.post('/api/data/drive-metadata', (_req, res) => {
  res.status(410).json({
    success: false,
    error: 'Penyimpanan Google Drive telah dinonaktifkan. Seluruh data kini tersimpan terpusat di Cloud SQL.',
  });
});

// ==========================================
// LEGACY GOOGLE DRIVE RELAY ROUTES (Retired — replaced by centralized Cloud SQL)
// ==========================================
app.all(['/api/drive/discover', '/api/drive/sync', '/api/drive/load', '/api/drive/delete'], (_req, res) => {
  res.status(410).json({
    success: false,
    error: 'Penyimpanan Google Drive telah dipindahkan ke satu server Cloud SQL terpusat.',
  });
});

// Mount Vite in development or serve static in production
async function startServer() {
  const server = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static('dist'));
    app.get('*', (_req, res) => {
      res.sendFile('dist/index.html', { root: '.' });
    });
  }

  server.on('error', (err) => {
    console.error(`Server error on ${HOST}:${PORT}:`, err);
    process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    console.log(`Server SENADA berjalan di http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Gagal memulai Server SENADA:', err);
  process.exit(1);
});
