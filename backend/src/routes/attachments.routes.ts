import { Router, Request, Response, NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import { PrismaClient } from '@prisma/client';
import { authMiddleware } from '../middleware/auth';
import { UPLOADS_DIR, uploadFile, sendStoredFile } from '../middleware/upload';
import { canAccessTicket } from '../services/access.service';

const router = Router();
const prisma = new PrismaClient();

// Verifica l'accesso prima di ricevere il file
async function requireTicketAccess(req: Request, res: Response, next: NextFunction) {
  try {
    const ticket = await prisma.ticket.findUnique({ where: { id: req.params.ticketId } });
    if (!ticket) return res.status(404).json({ error: 'Ticket non trovato' });
    if (!(await canAccessTicket(req.user!, ticket))) return res.status(403).json({ error: 'Accesso negato' });
    next();
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
}

// Upload allegato
router.post('/tickets/:ticketId/attachments', authMiddleware, requireTicketAccess, uploadFile, async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Nessun file caricato' });

    const attachment = await prisma.ticketAttachment.create({
      data: {
        ticketId: req.params.ticketId,
        uploadedById: req.user!.userId,
        filename: req.file.filename,
        originalName: req.file.originalname,
        mimetype: req.file.mimetype,
        size: req.file.size,
      },
      include: { uploadedBy: { select: { id: true, name: true } } },
    });

    res.status(201).json(attachment);
  } catch (err: any) {
    if (req.file) fs.unlinkSync(req.file.path);
    res.status(500).json({ error: err.message || 'Errore server' });
  }
});

// Scarica/visualizza allegato
router.get('/attachments/:id', authMiddleware, async (req, res) => {
  try {
    const attachment = await prisma.ticketAttachment.findUnique({
      where: { id: req.params.id },
      include: { ticket: { select: { projectId: true, creatorId: true, type: true } } },
    });
    if (!attachment) return res.status(404).json({ error: 'Allegato non trovato' });
    if (!(await canAccessTicket(req.user!, attachment.ticket))) return res.status(403).json({ error: 'Accesso negato' });

    sendStoredFile(res, attachment);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Elimina allegato
router.delete('/attachments/:id', authMiddleware, async (req, res) => {
  try {
    const attachment = await prisma.ticketAttachment.findUnique({ where: { id: req.params.id } });
    if (!attachment) return res.status(404).json({ error: 'Allegato non trovato' });

    // Solo chi ha caricato o admin può eliminare
    if (attachment.uploadedById !== req.user!.userId && req.user!.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Non autorizzato' });
    }

    const filePath = path.join(UPLOADS_DIR, attachment.filename);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

    await prisma.ticketAttachment.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

export default router;
