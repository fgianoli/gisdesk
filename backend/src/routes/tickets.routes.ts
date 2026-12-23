import { Router } from 'express';
import { PrismaClient, TicketStatus } from '@prisma/client';
import { authMiddleware, adminOnly, adminOrProjectAdmin } from '../middleware/auth';
import { onTicketCreated, onTicketUpdated } from '../services/ticket-events.service';
import { addComment } from '../services/comment.service';
import { calculateSlaDeadline, calculateSlaResponseDeadline, getSlaStatus } from '../services/sla.service';
import { validate } from '../middleware/validate';
import { createTicketSchema, createCommentSchema } from '../middleware/schemas';
import { logAudit } from './audit.routes';
import { canAccessTicket, ensureProjectAccess, ensureTicketAccess } from '../services/access.service';
import { sanitizeRichText } from '../services/sanitize.service';

const router = Router();
const prisma = new PrismaClient();

// Export tickets as CSV
router.get('/export', authMiddleware, async (req, res) => {
  try {
    const { projectId, status, priority, type } = req.query;
    const where: any = {};

    if (projectId) where.projectId = projectId;
    if (status) where.status = status;
    if (priority) where.priority = priority;
    if (type) where.type = type;

    if (!['ADMIN', 'PROJECT_ADMIN'].includes(req.user!.role)) {
      where.project = { members: { some: { userId: req.user!.userId } } };
      where.type = 'STANDARD';
    } else if (req.user!.role === 'PROJECT_ADMIN') {
      where.project = { members: { some: { userId: req.user!.userId } } };
    }

    const tickets = await prisma.ticket.findMany({
      where,
      include: {
        project: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true } },
        assignee: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const escCsv = (v: string) => `"${(v || '').replace(/"/g, '""')}"`;
    const headers = ['ID', 'Titolo', 'Progetto', 'Stato', 'Priorità', 'Tipo', 'Creatore', 'Assegnatario', 'Creato Il', 'SLA Scadenza'];
    const rows = tickets.map((t) => [
      escCsv(t.id),
      escCsv(t.title),
      escCsv(t.project?.name || ''),
      escCsv(t.status),
      escCsv(t.priority),
      escCsv(t.type),
      escCsv(t.creator?.name || ''),
      escCsv(t.assignee?.name || ''),
      escCsv(new Date(t.createdAt).toLocaleString('it-IT')),
      escCsv(t.slaDeadline ? new Date(t.slaDeadline).toLocaleString('it-IT') : ''),
    ]);

    const csv = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="tickets_${new Date().toISOString().split('T')[0]}.csv"`);
    res.send(csv);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Elenco ticket. Con ?page= restituisce una pagina { items, total, page, pageSize }, altrimenti l'elenco completo.
router.get('/', authMiddleware, async (req, res) => {
  try {
    const { projectId, status, priority, type, tagId, q } = req.query;
    const where: any = {};
    const isStaff = ['ADMIN', 'PROJECT_ADMIN'].includes(req.user!.role);

    if (projectId) where.projectId = projectId;
    if (status) where.status = status;
    if (priority) where.priority = priority;
    if (type) where.type = type;
    if (tagId) where.tags = { some: { tagId } };
    if (typeof q === 'string' && q.trim()) {
      where.OR = [
        { title: { contains: q.trim(), mode: 'insensitive' } },
        { description: { contains: q.trim(), mode: 'insensitive' } },
      ];
    }
    if (req.user!.role !== 'ADMIN') where.project = { members: { some: { userId: req.user!.userId } } };
    if (!isStaff) where.type = 'STANDARD';

    const paged = req.query.page !== undefined;
    const page = Math.max(1, parseInt(String(req.query.page), 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize), 10) || 25));

    const [tickets, total] = await Promise.all([
      prisma.ticket.findMany({
        where,
        include: {
          project: { select: { id: true, name: true } },
          creator: { select: { id: true, name: true, email: true } },
          assignee: { select: { id: true, name: true, email: true } },
          _count: { select: { comments: isStaff ? true : { where: { isInternal: false } } } },
          tags: { include: { tag: true } },
          // Letto da almeno un amministratore
          reads: { select: { ticketId: true }, take: 1 },
        },
        // L'id rende l'ordine stabile tra una pagina e l'altra
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(paged ? { skip: (page - 1) * pageSize, take: pageSize } : {}),
      }),
      paged ? prisma.ticket.count({ where }) : 0,
    ]);

    // La descrizione può essere lunga e gli elenchi non la mostrano
    const items = tickets.map(({ description, reads, ...ticket }) => ({
      ...ticket,
      slaStatus: getSlaStatus(ticket.slaDeadline),
      isUnread: isStaff && reads.length === 0,
    }));
    res.json(paged ? { items, total, page, pageSize } : items);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Get single ticket
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    if (!(await ensureTicketAccess(req, res, req.params.id))) return;
    const isAdmin = ['ADMIN', 'PROJECT_ADMIN'].includes(req.user!.role);
    const ticket = await prisma.ticket.findUnique({
      where: { id: req.params.id },
      include: {
        project: { select: { id: true, name: true, slaHours: true } },
        creator: { select: { id: true, name: true, email: true } },
        assignee: { select: { id: true, name: true, email: true } },
        comments: {
          where: isAdmin ? {} : { isInternal: false },
          include: { user: { select: { id: true, name: true } } },
          orderBy: { createdAt: 'asc' },
        },
        history: {
          include: { user: { select: { id: true, name: true } } },
          orderBy: { createdAt: 'desc' },
        },
        attachments: {
          where: isAdmin ? {} : { isInternal: false },
          include: { uploadedBy: { select: { id: true, name: true } } },
          orderBy: { createdAt: 'asc' },
        },
        tags: { include: { tag: true } },
      },
    });
    // Append satisfaction separately to avoid TS error before migration
    let satisfactionData = null;
    try { satisfactionData = await (prisma as any).ticketSatisfaction.findUnique({ where: { ticketId: req.params.id } }); } catch {}
    const ticketWithSatisfaction = ticket ? { ...ticket, satisfaction: satisfactionData } : null;

    if (!ticket) return res.status(404).json({ error: 'Ticket non trovato' });

    // Clients can't see service tickets
    if (!isAdmin && ticket.type === 'SERVICE') {
      return res.status(403).json({ error: 'Accesso negato' });
    }

    // Mark as read for ADMIN / PROJECT_ADMIN
    if (['ADMIN', 'PROJECT_ADMIN'].includes(req.user!.role)) {
      await prisma.ticketRead.upsert({
        where: { ticketId_userId: { ticketId: req.params.id, userId: req.user!.userId } },
        update: { readAt: new Date() },
        create: { ticketId: req.params.id, userId: req.user!.userId },
      });
    }

    res.json({ ...ticketWithSatisfaction, slaStatus: getSlaStatus(ticket.slaDeadline) });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Create ticket
router.post('/', authMiddleware, validate(createTicketSchema), async (req, res) => {
  try {
    const { projectId, title, description, priority, type, assigneeId } = req.body;

    // Only admins/project_admins can create SERVICE tickets
    if (type === 'SERVICE' && !['ADMIN', 'PROJECT_ADMIN'].includes(req.user!.role)) {
      return res.status(403).json({ error: 'Solo gli admin possono creare ticket di servizio' });
    }

    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) return res.status(404).json({ error: 'Progetto non trovato' });
    if (!(await ensureProjectAccess(req, res, projectId))) return;

    // Calculate both SLA deadlines from creation time
    const ticketPriority = (priority || 'MEDIUM') as string;
    const ticketType = (type || 'STANDARD') as string;
    const createdAt = new Date();
    const slaDeadline = ticketType !== 'SERVICE'
      ? calculateSlaDeadline(project, ticketPriority, createdAt)
      : null;
    const slaResponseDeadline = ticketType !== 'SERVICE'
      ? calculateSlaResponseDeadline(project, ticketPriority, createdAt)
      : null;

    let ticket = await prisma.ticket.create({
      data: {
        projectId,
        creatorId: req.user!.userId,
        assigneeId: assigneeId || null,
        title,
        description: sanitizeRichText(description),
        priority: ticketPriority as any,
        type: ticketType as any,
        slaDeadline,
        slaResponseDeadline,
        takenChargeAt: null,
      },
      include: {
        project: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true, email: true } },
      },
    });

    // Auto-assignment: if no assigneeId, check AssignmentRule
    if (!ticket.assigneeId) {
      try {
        const rule = await (prisma as any).assignmentRule?.findFirst({
          where: {
            isActive: true,
            OR: [
              { projectId: ticket.projectId },
              { projectId: null },
            ],
            AND: [
              { OR: [{ priority: ticket.priority }, { priority: null }] },
              { OR: [{ type: ticket.type }, { type: null }] },
            ],
          },
          orderBy: { sortOrder: 'asc' },
        });
        if (rule) {
          await prisma.ticket.update({
            where: { id: ticket.id },
            data: { assigneeId: rule.assigneeId },
          });
          ticket = { ...ticket, assigneeId: rule.assigneeId };
        }
      } catch { /* AssignmentRule model may not exist yet */ }
    }

    // Audit log
    await logAudit(prisma, req.user!.userId, 'TICKET_CREATED', 'Ticket', ticket.id, JSON.stringify({ title: ticket.title, projectId: ticket.projectId }), req.ip || undefined);

    onTicketCreated(ticket, ticketPriority);

    res.status(201).json(ticket);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Update ticket
router.put('/:id', authMiddleware, async (req, res) => {
  try {
    if (!(await ensureTicketAccess(req, res, req.params.id))) return;
    const ticket = await prisma.ticket.findUnique({
      where: { id: req.params.id },
      include: { project: { select: { id: true, name: true, slaHours: true, slaCriticalHours: true, slaHighHours: true, slaMediumHours: true, slaLowHours: true } } },
    });
    if (!ticket) return res.status(404).json({ error: 'Ticket non trovato' });

    // Only admins/project_admins can update priority
    const { title, status, priority, assigneeId } = req.body;
    const description = req.body.description === undefined ? undefined : sanitizeRichText(String(req.body.description));
    const data: any = {};
    const historyEntries: { field: string; oldValue: string; newValue: string }[] = [];

    if (title !== undefined && title !== ticket.title) {
      data.title = title;
      historyEntries.push({ field: 'title', oldValue: ticket.title, newValue: title });
    }
    if (description !== undefined && description !== ticket.description) {
      data.description = description;
      historyEntries.push({ field: 'description', oldValue: ticket.description, newValue: description });
    }
    if (status !== undefined && status !== ticket.status) {
      data.status = status;
      historyEntries.push({ field: 'status', oldValue: ticket.status, newValue: status });

      // Record first "presa in carico" timestamp (response SLA met when this is set)
      if (status === 'IN_PROGRESS' && !ticket.takenChargeAt) {
        data.takenChargeAt = new Date();
        // slaDeadline (resolution) was already set at creation — do not overwrite
        // slaResponseDeadline is already set at creation — takenChargeAt marks when response SLA was met
      }
    }
    if (priority !== undefined && priority !== ticket.priority) {
      if (!['ADMIN', 'PROJECT_ADMIN'].includes(req.user!.role)) {
        return res.status(403).json({ error: 'Solo gli admin possono modificare la priorità' });
      }
      data.priority = priority;
      historyEntries.push({ field: 'priority', oldValue: ticket.priority, newValue: priority });
    }
    if (assigneeId !== undefined && assigneeId !== ticket.assigneeId) {
      data.assigneeId = assigneeId || null;
      historyEntries.push({ field: 'assignee', oldValue: ticket.assigneeId || 'nessuno', newValue: assigneeId || 'nessuno' });
    }

    const updated = await prisma.ticket.update({
      where: { id: req.params.id },
      data,
      include: {
        project: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true, email: true } },
        assignee: { select: { id: true, name: true, email: true } },
      },
    });

    // Record history
    for (const entry of historyEntries) {
      await prisma.ticketHistory.create({
        data: { ticketId: ticket.id, userId: req.user!.userId, ...entry },
      });
    }

    // Audit log
    if (historyEntries.length > 0) {
      await logAudit(prisma, req.user!.userId, 'TICKET_UPDATED', 'Ticket', ticket.id, JSON.stringify(historyEntries), req.ip || undefined);
    }

    onTicketUpdated(updated, historyEntries, req.user!.userId);

    res.json(updated);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Add comment
router.post('/:id/comments', authMiddleware, validate(createCommentSchema), async (req, res) => {
  try {
    const ticket = await prisma.ticket.findUnique({
      where: { id: req.params.id },
      include: { project: { select: { id: true, name: true } } },
    });
    if (!ticket) return res.status(404).json({ error: 'Ticket non trovato' });
    if (!(await canAccessTicket(req.user!, ticket))) return res.status(403).json({ error: 'Accesso negato' });

    // Le note interne le scrive solo l'admin
    const isInternal = req.user!.role === 'ADMIN' && req.body.isInternal === true;
    const comment = await addComment(ticket, req.user!.userId, req.body.content, isInternal);

    // Audit log for comment
    await logAudit(prisma, req.user!.userId, 'COMMENT_ADDED', 'Ticket', req.params.id, `Comment on: ${ticket.title}`, req.ip || undefined);

    res.status(201).json(comment);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Merge ticket (admin only): merge source ticket into targetId
router.post('/:id/merge', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { targetId } = req.body;
    if (!targetId) return res.status(400).json({ error: 'targetId è obbligatorio' });
    if (targetId === req.params.id) return res.status(400).json({ error: 'Non puoi unire un ticket con se stesso' });

    const [source, target] = await Promise.all([
      prisma.ticket.findUnique({ where: { id: req.params.id }, include: { comments: true, attachments: true } }),
      prisma.ticket.findUnique({ where: { id: targetId } }),
    ]);

    if (!source) return res.status(404).json({ error: 'Ticket sorgente non trovato' });
    if (!target) return res.status(404).json({ error: 'Ticket destinazione non trovato' });

    // Copy comments from source to target with a note
    for (const c of source.comments) {
      await prisma.ticketComment.create({
        data: {
          ticketId: targetId,
          userId: c.userId,
          content: `[Unito da ticket #${source.id}] ${c.content}`,
          isInternal: c.isInternal,
          createdAt: c.createdAt,
        },
      });
    }

    // Copy attachments reference (update ticketId)
    for (const att of source.attachments) {
      await prisma.ticketAttachment.update({
        where: { id: att.id },
        data: { ticketId: targetId },
      });
    }

    // Add comment to target
    await prisma.ticketComment.create({
      data: {
        ticketId: targetId,
        userId: req.user!.userId,
        content: sanitizeRichText(`<p>Il ticket <strong>#${source.id}</strong> ("${source.title}") è stato unito in questo ticket.</p>`),
        isInternal: true,
      },
    });

    // Close source ticket with comment
    await prisma.ticketComment.create({
      data: {
        ticketId: source.id,
        userId: req.user!.userId,
        content: `<p>Questo ticket è stato <strong>unito</strong> nel ticket <a href="/tickets/${targetId}">#${targetId}</a>.</p>`,
        isInternal: false,
      },
    });

    await prisma.ticket.update({
      where: { id: source.id },
      data: { status: 'CLOSED' },
    });

    await logAudit(prisma, req.user!.userId, 'TICKET_MERGED', 'Ticket', source.id, JSON.stringify({ targetId }), req.ip || undefined);

    const updatedTarget = await prisma.ticket.findUnique({
      where: { id: targetId },
      include: {
        project: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true, email: true } },
        assignee: { select: { id: true, name: true, email: true } },
        tags: { include: { tag: true } },
      },
    });

    res.json(updatedTarget);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Mark ticket as unread globally (delete all TicketRead rows for this ticket)
router.delete('/:id/read', authMiddleware, adminOrProjectAdmin, async (req, res) => {
  try {
    if (!(await ensureTicketAccess(req, res, req.params.id))) return;
    await prisma.ticketRead.deleteMany({ where: { ticketId: req.params.id } });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Delete ticket (admin or ticket creator)
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    if (!(await ensureTicketAccess(req, res, req.params.id))) return;
    const ticket = await prisma.ticket.findUnique({ where: { id: req.params.id } });
    if (!ticket) return res.status(404).json({ error: 'Ticket non trovato' });

    if (req.user!.role !== 'ADMIN' && ticket.creatorId !== req.user!.userId) {
      return res.status(403).json({ error: 'Non autorizzato: puoi eliminare solo i tuoi ticket' });
    }

    await logAudit(prisma, req.user!.userId, 'TICKET_DELETED', 'Ticket', ticket.id, JSON.stringify({ title: ticket.title }), req.ip || undefined);
    await prisma.ticket.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Submit satisfaction survey
router.post('/:id/satisfaction', authMiddleware, async (req, res) => {
  try {
    const { rating, comment } = req.body;
    if (!rating || rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'Valutazione non valida (1-5)' });
    }
    if (!(await ensureTicketAccess(req, res, req.params.id))) return;

    const ticket = await prisma.ticket.findUnique({ where: { id: req.params.id } });
    if (!ticket) return res.status(404).json({ error: 'Ticket non trovato' });
    if (ticket.status !== 'RESOLVED' && ticket.status !== 'CLOSED') {
      return res.status(400).json({ error: 'Il ticket deve essere risolto o chiuso per lasciare una valutazione' });
    }

    const satisfaction = await (prisma as any).ticketSatisfaction.upsert({
      where: { ticketId: req.params.id },
      update: { rating, comment: comment || null },
      create: { ticketId: req.params.id, rating, comment: comment || null },
    });

    res.status(201).json(satisfaction);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

export default router;
