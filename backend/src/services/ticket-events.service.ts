import { PrismaClient, Ticket } from '@prisma/client';
import { createNotification } from '../routes/notifications.routes';
import {
  MailTicket, EmailContent, sendTicketEmail, slaEmail, ticketAssignedEmail, ticketCommentEmail, ticketConfirmationEmail,
  ticketCreatedEmail, ticketStatusChangedEmail, ticketSurveyEmail, ticketUpdatedEmail,
} from './email.service';
import { fireWebhooks } from './webhook.service';

const prisma = new PrismaClient();

type EmailPref = 'emailOnTicketCreated' | 'emailOnStatusChange' | 'emailOnComment' | 'emailOnSlaWarning';
export type TicketWithProject = Ticket & { project: { id: string; name: string } };

interface Person {
  id: string;
  name: string;
  email: string;
  role: string;
  active: boolean;
  notificationPrefs: Record<EmailPref, boolean> | null;
}

const personSelect = {
  id: true, name: true, email: true, role: true, active: true, notificationPrefs: true,
} as const;

const statusLabels: Record<string, string> = {
  OPEN: 'Aperto', IN_PROGRESS: 'In lavorazione', WAITING: 'In attesa', RESOLVED: 'Risolto', CLOSED: 'Chiuso',
};

const isStaff = (person: Person) => person.role === 'ADMIN' || person.role === 'PROJECT_ADMIN';
const mailTicket = (ticket: TicketWithProject): MailTicket => ({ id: ticket.id, title: ticket.title, projectName: ticket.project.name });
const webhookData = (ticket: TicketWithProject) => ({
  id: ticket.id, title: ticket.title, status: ticket.status, priority: ticket.priority, type: ticket.type,
  project: ticket.project, creatorId: ticket.creatorId, assigneeId: ticket.assigneeId,
});

async function loadPeople(ticket: TicketWithProject) {
  const [members, creator, assignee] = await Promise.all([
    prisma.projectUser.findMany({ where: { projectId: ticket.projectId }, include: { user: { select: personSelect } } }),
    prisma.user.findUnique({ where: { id: ticket.creatorId }, select: personSelect }),
    ticket.assigneeId ? prisma.user.findUnique({ where: { id: ticket.assigneeId }, select: personSelect }) : null,
  ]);
  let managers = members.filter((m) => m.role === 'MANAGER').map((m) => m.user as Person);
  // Senza un gestore attivo nessuno del supporto verrebbe avvisato: in quel caso tocca agli admin
  if (!managers.some((m) => m.active)) {
    managers = (await prisma.user.findMany({ where: { role: 'ADMIN', active: true }, select: personSelect })) as Person[];
  }
  return {
    managers,
    members: members.map((m) => m.user as Person),
    creator: creator as Person | null,
    assignee: assignee as Person | null,
  };
}

/** Toglie doppioni, utenti disattivati, chi ha fatto l'azione e chi non può vedere il ticket. */
function recipients(people: (Person | null | undefined)[], ticket: Ticket, actorId?: string, staffOnly = false): Person[] {
  const unique = new Map<string, Person>();
  for (const person of people) {
    if (!person || !person.active || person.id === actorId) continue;
    if ((staffOnly || ticket.type === 'SERVICE') && !isStaff(person)) continue;
    unique.set(person.id, person);
  }
  return [...unique.values()];
}

async function email(people: Person[], ticketId: string, content: EmailContent, pref: EmailPref) {
  for (const person of people) {
    if (person.notificationPrefs?.[pref] === false) continue;
    await sendTicketEmail(person, ticketId, content);
  }
}

async function notify(people: Person[], ticketId: string, type: string, title: string, body: string) {
  await Promise.all(people.map((p) => createNotification(prisma, p.id, type, title, body, `/tickets/${ticketId}`)));
}

/** Email, notifiche e webhook partono dopo la risposta: chi salva non aspetta il server di posta. */
function inBackground(task: () => Promise<unknown>) {
  task().catch((err) => console.error('[EVENTI TICKET]', err));
}

export function onTicketCreated(ticket: TicketWithProject, priority: string) {
  inBackground(async () => {
    const mail = mailTicket(ticket);
    const { managers, members, creator, assignee } = await loadPeople(ticket);
    const assigned = recipients([assignee], ticket, ticket.creatorId);
    const others = recipients([...members, ...managers], ticket, ticket.creatorId).filter((p) => p.id !== ticket.assigneeId);

    await Promise.all([
      notify(recipients(managers, ticket, ticket.creatorId).filter((p) => p.id !== ticket.assigneeId),
        ticket.id, 'TICKET_CREATED', `Nuovo ticket: ${ticket.title}`, ticket.project.name),
      notify(assigned, ticket.id, 'TICKET_ASSIGNED', `Ticket assegnato a te: ${ticket.title}`, ticket.project.name),
      fireWebhooks('ticket.created', ticket.projectId, webhookData(ticket)),
    ]);
    await email(others, ticket.id, await ticketCreatedEmail(mail), 'emailOnTicketCreated');
    await email(assigned, ticket.id, await ticketAssignedEmail(mail), 'emailOnTicketCreated');
    if (creator) await email(recipients([creator], ticket), ticket.id, await ticketConfirmationEmail(mail, priority), 'emailOnTicketCreated');
  });
}

export interface TicketChange {
  field: string;
  oldValue: string;
  newValue: string;
}

export function onTicketUpdated(ticket: TicketWithProject, changes: TicketChange[], actorId: string) {
  if (changes.length === 0) return;
  inBackground(async () => {
    const mail = mailTicket(ticket);
    const { members, managers, creator, assignee } = await loadPeople(ticket);
    const status = changes.find((c) => c.field === 'status');
    const reassigned = changes.some((c) => c.field === 'assignee') && !!assignee;
    const assigned = reassigned ? recipients([assignee], ticket, actorId) : [];

    await Promise.all([
      notify(assigned, ticket.id, 'TICKET_ASSIGNED', `Ticket assegnato a te: ${ticket.title}`, ticket.project.name),
      status
        ? notify(recipients([creator, assignee, ...managers], ticket, actorId), ticket.id, 'TICKET_STATUS',
            `${statusLabels[status.newValue] || status.newValue}: ${ticket.title}`, ticket.project.name)
        : null,
      fireWebhooks('ticket.updated', ticket.projectId, { ...webhookData(ticket), changes }),
      status?.newValue === 'CLOSED' ? fireWebhooks('ticket.closed', ticket.projectId, webhookData(ticket)) : null,
    ]);

    // Chi ha aperto il ticket riceve solo i cambi di stato, il resto del progetto ogni modifica
    if (status && creator) {
      const done = status.newValue === 'RESOLVED' || status.newValue === 'CLOSED';
      const content = done
        ? await ticketSurveyEmail(mail, status.newValue)
        : await ticketStatusChangedEmail(mail, status.oldValue, status.newValue);
      await email(recipients([creator], ticket, actorId), ticket.id, content, 'emailOnStatusChange');
    }
    await email(assigned, ticket.id, await ticketAssignedEmail(mail), 'emailOnStatusChange');
    const others = recipients(members, ticket, actorId)
      .filter((p) => p.id !== ticket.creatorId && !assigned.some((a) => a.id === p.id));
    await email(others, ticket.id, await ticketUpdatedEmail(mail, changes), 'emailOnStatusChange');
  });
}

const plainText = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export function onCommentAdded(
  ticket: TicketWithProject,
  comment: { userId: string; content: string; isInternal: boolean },
  authorName: string,
) {
  inBackground(async () => {
    const mail = mailTicket(ticket);
    const { members, managers, creator, assignee } = await loadPeople(ticket);
    const participants = await prisma.ticketComment.findMany({
      where: { ticketId: ticket.id, ...(comment.isInternal ? {} : { isInternal: false }) },
      select: { user: { select: personSelect } },
      distinct: ['userId'],
    });

    const text = plainText(comment.content);
    const names = [...text.matchAll(/@([\p{L}\d._-]+)/gu)].map((m) => m[1].toLowerCase().replace(/[.]+$/, ''));
    const admins = names.length
      ? await prisma.user.findMany({ where: { role: 'ADMIN', active: true }, select: personSelect })
      : [];
    // Si può menzionare solo chi ha accesso al ticket
    const mentioned = recipients(
      [...members, creator, assignee, ...(admins as Person[])]
        .filter((p) => p && names.some((n) => p.name.toLowerCase().split(/\s+/).includes(n) || p.name.toLowerCase().replace(/\s+/g, '.') === n)),
      ticket, comment.userId, comment.isInternal,
    );
    const others = recipients(
      [creator, assignee, ...managers, ...participants.map((p) => p.user as Person)],
      ticket, comment.userId, comment.isInternal,
    ).filter((p) => !mentioned.some((m) => m.id === p.id));

    const preview = text.length > 140 ? `${text.slice(0, 140)}…` : text || 'Immagine';
    const label = comment.isInternal ? 'Nota interna' : 'Nuovo commento';
    await Promise.all([
      notify(mentioned, ticket.id, 'MENTION', `${authorName} ti ha menzionato: ${ticket.title}`, preview),
      notify(others, ticket.id, 'COMMENT', `${label}: ${ticket.title}`, `${authorName}: ${preview}`),
      comment.isInternal
        ? null
        : fireWebhooks('comment.created', ticket.projectId, { ticket: webhookData(ticket), author: authorName, text }),
    ]);

    // Le note interne restano dentro il sito
    if (comment.isInternal) return;
    await email(mentioned, ticket.id, await ticketCommentEmail(mail, authorName, comment.content, true), 'emailOnComment');
    await email(others, ticket.id, await ticketCommentEmail(mail, authorName, comment.content), 'emailOnComment');
  });
}

export async function onSlaDeadline(ticket: TicketWithProject & { slaDeadline: Date }, expired: boolean) {
  const { managers, assignee } = await loadPeople(ticket);
  const people = recipients([assignee, ...managers], ticket);
  await Promise.all([
    notify(people, ticket.id, 'SLA_ESCALATION', `SLA ${expired ? 'scaduta' : 'in scadenza'}: ${ticket.title}`, ticket.project.name),
    expired ? null : fireWebhooks('sla.warning', ticket.projectId, { ...webhookData(ticket), slaDeadline: ticket.slaDeadline }),
  ]);
  await email(people, ticket.id, await slaEmail(mailTicket(ticket), ticket.slaDeadline, expired), 'emailOnSlaWarning');
}
