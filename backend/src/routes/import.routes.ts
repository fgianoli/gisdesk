import { Router } from 'express';
import { PrismaClient, TicketPriority, TicketStatus, TicketType } from '@prisma/client';
import { parse } from 'csv-parse/sync';
import multer from 'multer';
import { authMiddleware, adminOnly } from '../middleware/auth';
import { sanitizeRichText } from '../services/sanitize.service';
import { calculateSlaDeadline, calculateSlaResponseDeadline } from '../services/sla.service';
import { logAudit } from './audit.routes';

const router = Router();
const prisma = new PrismaClient();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const COLUMNS: Record<string, string> = {
  progetto: 'project', project: 'project', projectid: 'project',
  titolo: 'title', title: 'title',
  descrizione: 'description', description: 'description',
  priorita: 'priority', priority: 'priority',
  stato: 'status', status: 'status',
  tipo: 'type', type: 'type',
};

const VALUES: Record<string, string> = {
  bassa: 'LOW', media: 'MEDIUM', alta: 'HIGH', critica: 'CRITICAL', 'richiesta funzionalita': 'FEATURE_REQUEST',
  aperto: 'OPEN', 'in lavorazione': 'IN_PROGRESS', 'in corso': 'IN_PROGRESS', 'in attesa': 'WAITING', risolto: 'RESOLVED', chiuso: 'CLOSED',
  servizio: 'SERVICE',
};

const plain = (s: string) => s.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Accetta sia i valori interni (HIGH) sia quelli in italiano (Alta). Vuoto = predefinito, sconosciuto = errore. */
function pick<T extends string>(raw: string, allowed: Record<string, T>, fallback: T, label: string): T {
  if (!raw?.trim()) return fallback;
  const value = (VALUES[plain(raw)] || raw.trim().toUpperCase()) as T;
  if (!(value in allowed)) throw new Error(`${label} "${raw}" non riconosciuto`);
  return value;
}

// POST /api/import/tickets - importa ticket da CSV
router.post('/tickets', authMiddleware, adminOnly, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Nessun file' });

    let rows: Record<string, string>[];
    try {
      rows = parse(req.file.buffer, {
        bom: true,
        delimiter: [';', ',', '\t'],
        columns: (header: string[]) => header.map((h) => COLUMNS[plain(h)] || plain(h)),
        skip_empty_lines: true,
        relax_column_count: true,
      });
    } catch (err: any) {
      return res.status(400).json({ error: `CSV non leggibile: ${err.message}` });
    }
    if (rows.length === 0) return res.status(400).json({ error: 'Il CSV non contiene righe' });
    if (!('project' in rows[0]) || !('title' in rows[0])) {
      return res.status(400).json({ error: 'Mancano le colonne obbligatorie "progetto" e "titolo"' });
    }

    const projects = await prisma.project.findMany();
    let imported = 0;
    const errors: string[] = [];
    for (const [i, row] of rows.entries()) {
      try {
        if (!row.project?.trim() || !row.title?.trim()) throw new Error('progetto e titolo sono obbligatori');
        const matches = projects.filter((p) => p.id === row.project.trim() || plain(p.name) === plain(row.project));
        if (matches.length === 0) throw new Error(`progetto "${row.project}" non trovato`);
        if (matches.length > 1) throw new Error(`più progetti si chiamano "${row.project}": usa l'ID`);

        const priority = pick(row.priority, TicketPriority, 'MEDIUM', 'priorità');
        const status = pick(row.status, TicketStatus, 'OPEN', 'stato');
        const type = pick(row.type, TicketType, 'STANDARD', 'tipo');
        const text = row.description || '';
        const now = new Date();
        const tracked = type !== 'SERVICE';
        await prisma.ticket.create({
          data: {
            projectId: matches[0].id,
            creatorId: req.user!.userId,
            title: row.title.trim().slice(0, 300),
            description: sanitizeRichText(/<\w+[^>]*>/.test(text) ? text : escapeHtml(text).replace(/\r?\n/g, '<br>')),
            priority,
            status,
            type,
            slaDeadline: tracked ? calculateSlaDeadline(matches[0], priority, now) : null,
            slaResponseDeadline: tracked ? calculateSlaResponseDeadline(matches[0], priority, now) : null,
          },
        });
        imported++;
      } catch (err: any) {
        errors.push(`Riga ${i + 2}: ${err.message}`);
      }
    }

    await logAudit(prisma, req.user!.userId, 'TICKETS_IMPORTED', 'Ticket', undefined, `${imported} importati, ${errors.length} errori`, req.ip);
    res.json({ imported, errors });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

export default router;
