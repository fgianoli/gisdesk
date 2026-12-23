import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { authMiddleware, adminOnly } from '../middleware/auth';
import { ensureProjectAccess, ensureTicketAccess } from '../services/access.service';

const router = Router();
const prisma = new PrismaClient();

const FIELD_TYPES = ['TEXT', 'NUMBER', 'DATE', 'SELECT', 'BOOLEAN'];
const optionList = (options: string | null) => (options || '').split(',').map((o) => o.trim()).filter(Boolean);

function checkValue(field: { fieldType: string; required: boolean; options: string | null }, value: string): string | null {
  if (!value) return field.required ? 'campo obbligatorio' : null;
  if (field.fieldType === 'NUMBER' && !Number.isFinite(Number(value))) return 'serve un numero';
  if (field.fieldType === 'DATE' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'data non valida';
  if (field.fieldType === 'BOOLEAN' && !['true', 'false'].includes(value)) return 'valore non valido';
  if (field.fieldType === 'SELECT' && !optionList(field.options).includes(value)) return 'scelta non prevista';
  return null;
}

function checkDefinition(fieldType: string, options: string | null | undefined): string | null {
  if (!FIELD_TYPES.includes(fieldType)) return 'Tipo di campo non valido';
  if (fieldType === 'SELECT' && optionList(options ?? null).length < 2) return 'Servono almeno due scelte, separate da virgola';
  return null;
}

router.get('/project/:projectId', authMiddleware, async (req, res) => {
  try {
    if (!(await ensureProjectAccess(req, res, req.params.projectId))) return;
    const fields = await prisma.customField.findMany({
      where: { projectId: req.params.projectId },
      orderBy: { sortOrder: 'asc' },
    });
    res.json(fields);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

router.post('/', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { projectId, name, fieldType, required, options } = req.body;
    if (!projectId || !name?.trim()) return res.status(400).json({ error: 'projectId e name obbligatori' });
    const error = checkDefinition(fieldType || 'TEXT', options);
    if (error) return res.status(400).json({ error });
    const field = await prisma.customField.create({
      data: { projectId, name, fieldType: fieldType || 'TEXT', required: required || false, options: options || null },
    });
    res.status(201).json(field);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

router.put('/:id', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { name, fieldType, required, options } = req.body;
    const existing = await prisma.customField.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Campo non trovato' });
    const error = checkDefinition(fieldType ?? existing.fieldType, options ?? existing.options);
    if (error) return res.status(400).json({ error });
    const field = await prisma.customField.update({
      where: { id: req.params.id },
      data: { ...(name && { name }), ...(fieldType && { fieldType }), ...(required !== undefined && { required }), ...(options !== undefined && { options }) },
    });
    res.json(field);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

router.delete('/:id', authMiddleware, adminOnly, async (req, res) => {
  try {
    await prisma.customField.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

// Get/set field values for a ticket
router.get('/ticket/:ticketId', authMiddleware, async (req, res) => {
  try {
    if (!(await ensureTicketAccess(req, res, req.params.ticketId))) return;
    const values = await prisma.customFieldValue.findMany({
      where: { ticketId: req.params.ticketId },
      include: { customField: true },
    });
    res.json(values);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

router.post('/ticket/:ticketId/values', authMiddleware, async (req, res) => {
  try {
    if (!(await ensureTicketAccess(req, res, req.params.ticketId))) return;
    const { values } = req.body; // [{ customFieldId, value }]
    if (!Array.isArray(values)) return res.status(400).json({ error: 'values deve essere un array' });

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: req.params.ticketId }, select: { projectId: true } });
    const fields = await prisma.customField.findMany({ where: { projectId: ticket.projectId } });
    const checked: { customFieldId: string; value: string }[] = [];
    for (const { customFieldId, value: raw } of values) {
      const field = fields.find((f) => f.id === customFieldId);
      if (!field) return res.status(400).json({ error: 'Campo non valido per questo progetto' });
      const value = String(raw ?? '').trim().slice(0, 2000);
      const error = checkValue(field, value);
      if (error) return res.status(400).json({ error: `${field.name}: ${error}` });
      checked.push({ customFieldId, value });
    }

    const results = await prisma.$transaction(
      checked.map(({ customFieldId, value }) =>
        prisma.customFieldValue.upsert({
          where: { customFieldId_ticketId: { customFieldId, ticketId: req.params.ticketId } },
          create: { customFieldId, ticketId: req.params.ticketId, value },
          update: { value },
        }),
      ),
    );
    res.json(results);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

export default router;
