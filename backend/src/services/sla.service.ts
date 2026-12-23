import { PrismaClient, TicketStatus } from '@prisma/client';
import { sendEmail, weeklyReportEmail } from './email.service';
import { onSlaDeadline } from './ticket-events.service';

const prisma = new PrismaClient();

type ProjectSlaConfig = {
  slaHours: number;
  slaCriticalHours?: number | null;
  slaHighHours?: number | null;
  slaMediumHours?: number | null;
  slaLowHours?: number | null;
  slaResponseCriticalHours?: number | null;
  slaResponseHighHours?: number | null;
  slaResponseMediumHours?: number | null;
  slaResponseLowHours?: number | null;
};

/** Resolution SLA deadline — from createdAt to ticket CLOSED/RESOLVED */
export function calculateSlaDeadline(
  project: ProjectSlaConfig,
  priority?: string,
  from?: Date,
): Date | null {
  if (priority === 'FEATURE_REQUEST') return null;
  let hours: number;
  switch (priority) {
    case 'CRITICAL': hours = project.slaCriticalHours ?? project.slaHours; break;
    case 'HIGH':     hours = project.slaHighHours ?? project.slaHours; break;
    case 'MEDIUM':   hours = project.slaMediumHours ?? project.slaHours; break;
    case 'LOW':      hours = project.slaLowHours ?? project.slaHours; break;
    default:         hours = project.slaHours;
  }
  const deadline = from ? new Date(from) : new Date();
  deadline.setHours(deadline.getHours() + hours);
  return deadline;
}

/** Response SLA deadline — from createdAt to first IN_PROGRESS (presa in carico) */
export function calculateSlaResponseDeadline(
  project: ProjectSlaConfig,
  priority?: string,
  from?: Date,
): Date | null {
  if (priority === 'FEATURE_REQUEST') return null;
  // If no response SLA configured for this priority, return null (not tracked)
  let hours: number | null = null;
  switch (priority) {
    case 'CRITICAL': hours = project.slaResponseCriticalHours ?? null; break;
    case 'HIGH':     hours = project.slaResponseHighHours ?? null; break;
    case 'MEDIUM':   hours = project.slaResponseMediumHours ?? null; break;
    case 'LOW':      hours = project.slaResponseLowHours ?? null; break;
  }
  if (hours === null) return null;
  const deadline = from ? new Date(from) : new Date();
  deadline.setHours(deadline.getHours() + hours);
  return deadline;
}

export function getSlaStatus(slaDeadline: Date | null): 'green' | 'yellow' | 'red' | 'none' {
  if (!slaDeadline) return 'none';
  const now = new Date();
  const remaining = slaDeadline.getTime() - now.getTime();
  const totalHours = remaining / (1000 * 60 * 60);

  if (totalHours <= 0) return 'red';
  if (totalHours <= 4) return 'yellow';
  return 'green';
}

const SLA_WARNING_HOURS = 2;

/** Un solo avviso prima della scadenza e uno dopo: le date di notifica impediscono i doppioni. */
export async function checkSla(now = new Date()) {
  const open = { status: { notIn: ['RESOLVED', 'CLOSED'] as TicketStatus[] } };
  const include = { project: { select: { id: true, name: true } } };
  const warningLimit = new Date(now.getTime() + SLA_WARNING_HOURS * 60 * 60 * 1000);

  const expiring = await prisma.ticket.findMany({
    where: { ...open, slaDeadline: { lte: warningLimit, gt: now }, slaWarningNotifiedAt: null },
    include,
  });
  const expired = await prisma.ticket.findMany({
    where: { ...open, slaDeadline: { lte: now }, slaExpiredNotifiedAt: null },
    include,
  });

  for (const [tickets, field] of [[expiring, 'slaWarningNotifiedAt'], [expired, 'slaExpiredNotifiedAt']] as const) {
    for (const ticket of tickets) {
      await prisma.ticket.update({ where: { id: ticket.id }, data: { [field]: now } });
      await onSlaDeadline(ticket as typeof ticket & { slaDeadline: Date }, field === 'slaExpiredNotifiedAt');
    }
  }
}

// Weekly report: every Monday at 8:00 AM
export async function sendWeeklyReport() {
  const admins = await prisma.user.findMany({
    where: { role: 'ADMIN', active: true, NOT: { notificationPrefs: { weeklyReport: false } } },
  });

  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const [totalTickets, openTickets, resolvedTickets, slaBreaches] = await Promise.all([
    prisma.ticket.count({ where: { createdAt: { gte: weekAgo } } }),
    prisma.ticket.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING'] } } }),
    prisma.ticket.count({ where: { status: { in: ['RESOLVED', 'CLOSED'] }, updatedAt: { gte: weekAgo } } }),
    prisma.ticket.count({ where: { slaDeadline: { lt: now }, status: { notIn: ['RESOLVED', 'CLOSED'] } } }),
  ]);

  for (const admin of admins) {
    try {
      await sendEmail(admin.email, await weeklyReportEmail(admin.name, { totalTickets, openTickets, resolvedTickets, slaBreaches }));
    } catch {}
  }
}

// Schedule weekly report every Monday at 8:00 AM
function scheduleWeeklyReport() {
  const now = new Date();
  const next = new Date();
  next.setHours(8, 0, 0, 0);
  // Find next Monday
  const daysUntilMonday = (1 - now.getDay() + 7) % 7 || 7;
  next.setDate(now.getDate() + daysUntilMonday);
  const msUntilNext = next.getTime() - now.getTime();
  setTimeout(() => {
    sendWeeklyReport().catch(() => {});
    setInterval(() => sendWeeklyReport().catch(() => {}), 7 * 24 * 60 * 60 * 1000);
  }, msUntilNext);
}

export function startSlaJobs() {
  const run = () => checkSla().catch((err) => console.error('[SLA]', err));
  run();
  setInterval(run, 5 * 60 * 1000);
  scheduleWeeklyReport();
}
