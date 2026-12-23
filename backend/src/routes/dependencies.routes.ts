import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { authMiddleware } from '../middleware/auth';
import { ensureTicketAccess } from '../services/access.service';

const router = Router();
const prisma = new PrismaClient();

// GET /api/dependencies/ticket/:ticketId
router.get('/ticket/:ticketId', authMiddleware, async (req, res) => {
  try {
    if (!(await ensureTicketAccess(req, res, req.params.ticketId))) return;

    // I titoli dei ticket di servizio non vanno mostrati ai clienti
    const visible = ['ADMIN', 'PROJECT_ADMIN'].includes(req.user!.role) ? {} : { type: 'STANDARD' as const };

    const blockedBy = await prisma.ticketDependency.findMany({
      where: { ticketId: req.params.ticketId, dependsOn: visible },
      include: {
        dependsOn: { select: { id: true, title: true, status: true } },
      },
    });

    const blocks = await prisma.ticketDependency.findMany({
      where: { dependsOnId: req.params.ticketId, ticket: visible },
      include: {
        ticket: { select: { id: true, title: true, status: true } },
      },
    });

    res.json({ blockedBy, blocks });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// POST /api/dependencies
router.post('/', authMiddleware, async (req, res) => {
  try {
    const { ticketId, dependsOnId } = req.body;
    if (!ticketId || !dependsOnId) {
      return res.status(400).json({ error: 'ticketId e dependsOnId sono obbligatori' });
    }
    if (ticketId === dependsOnId) {
      return res.status(400).json({ error: 'Un ticket non può dipendere da se stesso' });
    }

    if (!(await ensureTicketAccess(req, res, ticketId))) return;
    if (!(await ensureTicketAccess(req, res, dependsOnId))) return;

    const dep = await prisma.ticketDependency.create({
      data: { ticketId, dependsOnId },
      include: {
        ticket: { select: { id: true, title: true, status: true } },
        dependsOn: { select: { id: true, title: true, status: true } },
      },
    });
    res.status(201).json(dep);
  } catch (err: any) {
    if (err.code === 'P2002') {
      return res.status(409).json({ error: 'Dipendenza già esistente' });
    }
    res.status(500).json({ error: 'Errore server' });
  }
});

// DELETE /api/dependencies/:id
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    const dep = await prisma.ticketDependency.findUnique({ where: { id: req.params.id } });
    if (!dep) return res.status(404).json({ error: 'Dipendenza non trovata' });
    if (!(await ensureTicketAccess(req, res, dep.ticketId))) return;

    await prisma.ticketDependency.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

export default router;
