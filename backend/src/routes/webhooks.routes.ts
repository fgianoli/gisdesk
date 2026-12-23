import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { authMiddleware, adminOnly } from '../middleware/auth';
import { deliverWebhook } from '../services/webhook.service';

const router = Router();
const prisma = new PrismaClient();

router.get('/', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { projectId } = req.query;
    const where: any = {};
    if (projectId) where.projectId = projectId as string;
    const hooks = await prisma.webhook.findMany({ where, orderBy: { createdAt: 'desc' } });
    res.json(hooks);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

router.post('/', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { projectId, name, url, events, secret } = req.body;
    if (!/^https?:\/\//i.test(String(url))) return res.status(400).json({ error: 'URL non valido' });
    if (!name || !url || !events) return res.status(400).json({ error: 'name, url, events obbligatori' });
    const hook = await prisma.webhook.create({
      data: { projectId: projectId || null, name, url, events: Array.isArray(events) ? events.join(',') : events, secret: secret || null },
    });
    res.status(201).json(hook);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

router.put('/:id', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { name, url, events, secret, active } = req.body;
    const hook = await prisma.webhook.update({
      where: { id: req.params.id },
      data: {
        ...(name && { name }),
        ...(url && { url }),
        ...(events && { events: Array.isArray(events) ? events.join(',') : events }),
        ...(secret !== undefined && { secret }),
        ...(active !== undefined && { active }),
      },
    });
    res.json(hook);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

router.delete('/:id', authMiddleware, adminOnly, async (req, res) => {
  try {
    await prisma.webhook.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Test webhook
router.post('/:id/test', authMiddleware, adminOnly, async (req, res) => {
  try {
    const hook = await prisma.webhook.findUnique({ where: { id: req.params.id } });
    if (!hook) return res.status(404).json({ error: 'Webhook non trovato' });
    const status = await deliverWebhook(hook, 'test', { message: 'GISdesk webhook test' });
    if (status >= 300) return res.status(502).json({ error: `Il server del webhook ha risposto ${status}` });
    res.json({ success: true, status });
  } catch (err: any) {
    res.status(502).json({ error: `Webhook non raggiungibile: ${err.cause?.code || err.message}` });
  }
});

export default router;
