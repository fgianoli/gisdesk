import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { authMiddleware, adminOnly } from '../middleware/auth';
import { fireWebhooks } from '../services/webhook.service';

const router = Router();
const prisma = new PrismaClient();

// POST /api/bulk/tickets
router.post('/tickets', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { ids, action, value } = req.body;
    if (!ids || !Array.isArray(ids) || !action) {
      return res.status(400).json({ error: 'ids e action obbligatori' });
    }

    let updated = 0;
    if (action === 'close') {
      const r = await prisma.ticket.updateMany({ where: { id: { in: ids } }, data: { status: 'CLOSED' } });
      updated = r.count;
    } else if (action === 'resolve') {
      const r = await prisma.ticket.updateMany({ where: { id: { in: ids } }, data: { status: 'RESOLVED' } });
      updated = r.count;
    } else if (action === 'assign' && value) {
      const r = await prisma.ticket.updateMany({ where: { id: { in: ids } }, data: { assigneeId: value } });
      updated = r.count;
    } else if (action === 'priority' && value) {
      const r = await prisma.ticket.updateMany({ where: { id: { in: ids } }, data: { priority: value } });
      updated = r.count;
    } else if (action === 'delete') {
      const r = await prisma.ticket.deleteMany({ where: { id: { in: ids } } });
      updated = r.count;
    }

    // Le azioni di massa non mandano email, per non sommergere i clienti, ma i sistemi collegati vanno avvisati
    if (action !== 'delete' && updated > 0) {
      const tickets = await prisma.ticket.findMany({ where: { id: { in: ids } }, include: { project: { select: { id: true, name: true } } } });
      for (const { description, ...ticket } of tickets) {
        void fireWebhooks('ticket.updated', ticket.projectId, ticket);
        if (action === 'close') void fireWebhooks('ticket.closed', ticket.projectId, ticket);
      }
    }

    res.json({ updated });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

export default router;
