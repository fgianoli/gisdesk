import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { authMiddleware, adminOnly } from '../middleware/auth';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { DEFAULT_SETTINGS, SECRET_KEYS, SettingKey, getInboundConfig, getMailConfig, getSettings } from '../services/settings.service';
import { deliverEmail, getLastMailFailure } from '../services/email.service';
import { testInbound } from '../services/inbound.service';

const router = Router();
const prisma = new PrismaClient();

const UPLOADS_DIR = process.env.UPLOADS_DIR || '/app/uploads';
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const logoStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `logo_${uuidv4()}${ext}`);
  },
});

const uploadLogo = multer({
  storage: logoStorage,
  limits: { fileSize: 2 * 1024 * 1024 }, // 2MB max
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml'];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Solo immagini JPEG, PNG, WebP, GIF o SVG'));
  },
});

// GET /public - nome app e logo (nessuna autenticazione, usato da Login e Sidebar)
router.get('/public', async (_req, res) => {
  try {
    const rows = await prisma.systemSetting.findMany({
      where: { key: { in: ['appName', 'appLogo'] } },
    });
    const result: Record<string, string> = { appName: DEFAULT_SETTINGS.appName, appLogo: '' };
    for (const row of rows) result[row.key] = row.value;
    res.json(result);
  } catch {
    res.json({ appName: DEFAULT_SETTINGS.appName, appLogo: '' });
  }
});

// POST /logo - upload logo (admin only)
router.post('/logo', authMiddleware, adminOnly, uploadLogo.single('logo'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Nessun file caricato' });

    // Cancella vecchio logo
    const existing = await prisma.systemSetting.findUnique({ where: { key: 'appLogo' } });
    if (existing?.value) {
      const oldPath = path.join(UPLOADS_DIR, existing.value);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }

    await prisma.systemSetting.upsert({
      where: { key: 'appLogo' },
      update: { value: req.file.filename },
      create: { key: 'appLogo', value: req.file.filename },
    });

    res.json({ filename: req.file.filename });
  } catch (err: any) {
    if (req.file) try { fs.unlinkSync(req.file.path); } catch {}
    res.status(500).json({ error: err.message || 'Errore server' });
  }
});

// DELETE /logo - rimuovi logo (admin only)
router.delete('/logo', authMiddleware, adminOnly, async (_req, res) => {
  try {
    const existing = await prisma.systemSetting.findUnique({ where: { key: 'appLogo' } });
    if (existing?.value) {
      const filePath = path.join(UPLOADS_DIR, existing.value);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }
    await prisma.systemSetting.upsert({
      where: { key: 'appLogo' },
      update: { value: '' },
      create: { key: 'appLogo', value: '' },
    });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// GET / - impostazioni (admin). Le password non escono mai dal server: si dice solo se sono impostate.
router.get('/', authMiddleware, adminOnly, async (_req, res) => {
  try {
    const settings: Record<string, string> = await getSettings();
    const secretsSet = Object.fromEntries(SECRET_KEYS.map((key) => [key, !!settings[key]]));
    for (const key of SECRET_KEYS) settings[key] = '';
    const mail = await getMailConfig();
    res.json({ ...settings, secretsSet, mailSource: mail.host ? mail.source : null, mailHost: mail.host, mailFailure: getLastMailFailure() });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// PUT / - salva (admin). Una password vuota lascia quella già salvata.
router.put('/', authMiddleware, adminOnly, async (req, res) => {
  try {
    const keys = (Object.keys(DEFAULT_SETTINGS) as SettingKey[]).filter((key) => key !== 'appLogo');
    for (const key of keys) {
      const value = req.body[key];
      if (value === undefined || (SECRET_KEYS.includes(key) && value === '')) continue;
      await prisma.systemSetting.upsert({
        where: { key },
        update: { value: String(value).trim() },
        create: { key, value: String(value).trim() },
      });
    }
    // Senza host o utente la password salvata non serve più
    const settings = await getSettings();
    if (!settings.smtpHost) await prisma.systemSetting.deleteMany({ where: { key: 'smtpPass' } });
    if (!settings.imapUser) await prisma.systemSetting.deleteMany({ where: { key: 'imapPass' } });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// POST /test-email - email di prova all'admin che la chiede, con la stessa configurazione delle email vere
router.post('/test-email', authMiddleware, adminOnly, async (req, res) => {
  try {
    const admin = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.userId } });
    const { source, host } = await getMailConfig();
    if (!host) return res.status(400).json({ error: 'Nessun server SMTP configurato' });
    await deliverEmail(admin.email, {
      subject: 'GISdesk - Email di prova',
      html: '<h2>Email di prova</h2><p>La configurazione SMTP funziona.</p>',
    });
    res.json({ success: true, message: `Email di prova inviata a ${admin.email} tramite ${host} (configurazione: ${source})` });
  } catch (err: any) {
    res.status(502).json({ error: err.message || 'Errore invio email' });
  }
});

// POST /test-imap - prova l'accesso alla casella delle risposte
router.post('/test-imap', authMiddleware, adminOnly, async (_req, res) => {
  try {
    const config = await getInboundConfig();
    if (!config) return res.status(400).json({ error: 'Attiva la funzione, completa i campi e salva prima di provare' });
    const unseen = await testInbound(config);
    res.json({ success: true, message: `Accesso riuscito, ${unseen} email non lette` });
  } catch (err: any) {
    res.status(502).json({ error: err.responseText || err.message || 'Accesso non riuscito' });
  }
});

// GET /inbound - ultime risposte ricevute via email
router.get('/inbound', authMiddleware, adminOnly, async (_req, res) => {
  try {
    res.json(await prisma.inboundEmail.findMany({ orderBy: { createdAt: 'desc' }, take: 20 }));
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

export default router;
