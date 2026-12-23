import nodemailer, { Transporter } from 'nodemailer';
import { PrismaClient } from '@prisma/client';
import { createNotification } from '../routes/notifications.routes';
import { getFrontendUrl, getInboundConfig, getMailConfig, MailConfig } from './settings.service';
import { replyMessageId, replyToken } from './reply-token.service';

/** Riga che separa la risposta dal testo citato: inbound.service taglia da qui in giù. */
export const REPLY_MARKER = '--- Rispondi sopra questa riga ---';

const prisma = new PrismaClient();

let cached: { key: string; transporter: Transporter } | null = null;

function getTransporter(config: MailConfig): Transporter {
  const key = JSON.stringify(config);
  if (cached?.key !== key) {
    cached?.transporter.close();
    cached = {
      key,
      transporter: nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.port === 465,
        auth: config.user ? { user: config.user, pass: config.pass } : undefined,
      }),
    };
  }
  return cached.transporter;
}

export interface EmailContent {
  subject: string;
  html: string;
}

interface SendOptions {
  messageId?: string;
  replyTo?: string;
}

/** Spedisce e segnala l'errore a chi chiama. */
export async function deliverEmail(to: string, { subject, html }: EmailContent, options: SendOptions = {}) {
  const config = await getMailConfig();
  if (!config.host) throw new Error('SMTP non configurato');
  await getTransporter(config).sendMail({
    from: config.from,
    to,
    subject: subject.replace(/[\r\n]+/g, ' '),
    html,
    ...options,
  });
}

let lastFailure: { at: string; message: string } | null = null;
export const getLastMailFailure = () => lastFailure;

/** Al primo errore dopo un periodo buono avvisa gli admin nel sito: per email non lo saprebbero mai. */
async function reportFailure(message: string) {
  const firstFailure = !lastFailure;
  lastFailure = { at: new Date().toISOString(), message };
  if (!firstFailure) return;
  const admins = await prisma.user.findMany({ where: { role: 'ADMIN', active: true }, select: { id: true } });
  for (const admin of admins) {
    await createNotification(prisma, admin.id, 'MAIL_ERROR', 'Le email di GISdesk non partono', message, '/settings');
  }
}

/** Come deliverEmail, ma un errore di posta non blocca l'operazione in corso. */
export async function sendEmail(to: string, content: EmailContent, options?: SendOptions) {
  try {
    await deliverEmail(to, content, options);
    lastFailure = null;
    console.log(`[EMAIL] Inviata a ${to}: ${content.subject}`);
  } catch (err: any) {
    console.error(`[EMAIL] Non inviata a ${to}: ${err.message}`);
    await reportFailure(err.message).catch(() => {});
  }
}

/** Email su un ticket: se la casella in ingresso è attiva, il destinatario può rispondere direttamente. */
export async function sendTicketEmail(user: { id: string; email: string }, ticketId: string, content: EmailContent) {
  const inbound = await getInboundConfig();
  if (!inbound) return sendEmail(user.email, content);

  const html = `
    <p style="color:#94a3b8;font-size:12px">${REPLY_MARKER}</p>
    ${content.html}
    <p style="color:#94a3b8;font-size:12px;margin-top:24px">Puoi rispondere a questa email, anche allegando foto: la risposta comparirà nel ticket.</p>
    <p style="color:#cbd5e1;font-size:10px">Rif. ${replyToken(ticketId, user.id)}</p>`;
  return sendEmail(user.email, { subject: content.subject, html }, {
    replyTo: inbound.address,
    messageId: replyMessageId(ticketId, user.id, inbound.address),
  });
}

// ─── Modelli ─────────────────────────────────────────────────────────────────

const esc = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const statusLabels: Record<string, string> = {
  OPEN: 'Aperto',
  IN_PROGRESS: 'In lavorazione',
  WAITING: 'In attesa',
  RESOLVED: 'Risolto',
  CLOSED: 'Chiuso',
};

const statusColors: Record<string, string> = {
  IN_PROGRESS: '#2563eb',
  WAITING: '#d97706',
  RESOLVED: '#16a34a',
  CLOSED: '#6b7280',
  OPEN: '#dc2626',
};

const priorityLabels: Record<string, string> = {
  CRITICAL: 'Critica',
  HIGH: 'Alta',
  MEDIUM: 'Media',
  LOW: 'Bassa',
  FEATURE_REQUEST: 'Richiesta funzionalità',
};

const fieldLabels: Record<string, string> = {
  title: 'Titolo',
  description: 'Descrizione',
  status: 'Stato',
  priority: 'Priorità',
  assignee: 'Assegnatario',
};

export interface MailTicket {
  id: string;
  title: string;
  projectName: string;
}

const layout = (title: string, color: string, body: string, button?: { url: string; label: string }) => `
  <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
    <h2 style="color:${color}">${title}</h2>
    ${body}
    ${button ? `<p><a href="${esc(button.url)}" style="background:${color};color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block">${button.label}</a></p>` : ''}
  </div>`;

const ticketLines = (ticket: MailTicket) =>
  `<p><strong>Progetto:</strong> ${esc(ticket.projectName)}</p><p><strong>Ticket:</strong> ${esc(ticket.title)}</p>`;

const ticketButton = async (ticket: MailTicket, label = 'Visualizza ticket', query = '') => ({
  url: `${await getFrontendUrl()}/tickets/${ticket.id}${query}`,
  label,
});

export async function ticketCreatedEmail(ticket: MailTicket): Promise<EmailContent> {
  return {
    subject: `[${ticket.projectName}] Nuovo ticket: ${ticket.title}`,
    html: layout('Nuovo ticket ricevuto', '#2563eb', ticketLines(ticket), await ticketButton(ticket)),
  };
}

export async function ticketConfirmationEmail(ticket: MailTicket, priority: string): Promise<EmailContent> {
  return {
    subject: `[${ticket.projectName}] Ticket ricevuto: ${ticket.title}`,
    html: layout(
      'Abbiamo ricevuto il tuo ticket',
      '#0f766e',
      `<p>Il tuo ticket è stato registrato e sarà preso in carico al più presto.</p>
       ${ticketLines(ticket)}
       <p><strong>Priorità:</strong> ${esc(priorityLabels[priority] || priority)}</p>
       <p>Riceverai un'email a ogni cambio di stato o nuovo commento.</p>`,
      await ticketButton(ticket, 'Segui il ticket'),
    ),
  };
}

export async function ticketAssignedEmail(ticket: MailTicket): Promise<EmailContent> {
  return {
    subject: `[${ticket.projectName}] Ticket assegnato a te: ${ticket.title}`,
    html: layout('Ti è stato assegnato un ticket', '#2563eb', ticketLines(ticket), await ticketButton(ticket)),
  };
}

export async function ticketStatusChangedEmail(ticket: MailTicket, oldStatus: string, newStatus: string): Promise<EmailContent> {
  const color = statusColors[newStatus] || '#1d4ed8';
  const notes: Record<string, string> = {
    IN_PROGRESS: '<p>Un operatore ha preso in carico il ticket e sta lavorando alla soluzione.</p>',
    WAITING: '<p>Il ticket è in attesa di informazioni o di una risposta da parte tua.</p>',
  };
  return {
    subject: `[${ticket.projectName}] Ticket ${(statusLabels[newStatus] || newStatus).toLowerCase()}: ${ticket.title}`,
    html: layout(
      'Aggiornamento del ticket',
      color,
      `${ticketLines(ticket)}
       <p><s style="color:#94a3b8">${esc(statusLabels[oldStatus] || oldStatus)}</s> &rarr; <strong style="color:${color}">${esc(statusLabels[newStatus] || newStatus)}</strong></p>
       ${notes[newStatus] || ''}`,
      await ticketButton(ticket),
    ),
  };
}

export async function ticketSurveyEmail(ticket: MailTicket, status: string): Promise<EmailContent> {
  const label = status === 'RESOLVED' ? 'risolto' : 'chiuso';
  return {
    subject: `[${ticket.projectName}] Ticket ${label}: ${ticket.title}`,
    html: layout(
      `Ticket ${label}`,
      '#16a34a',
      `${ticketLines(ticket)}<p>Ci farebbe piacere ricevere un tuo giudizio sul supporto ricevuto.</p>`,
      await ticketButton(ticket, 'Lascia una valutazione', '?survey=1'),
    ),
  };
}

export async function ticketUpdatedEmail(ticket: MailTicket, changes: { field: string; oldValue: string; newValue: string }[]): Promise<EmailContent> {
  const label = (field: string, value: string) =>
    field === 'status' ? statusLabels[value] || value : field === 'priority' ? priorityLabels[value] || value : value;
  // La descrizione può contenere HTML lungo: basta sapere che è cambiata
  const rows = changes.map((c) =>
    c.field === 'description'
      ? '<li>Descrizione modificata</li>'
      : `<li><strong>${fieldLabels[c.field] || esc(c.field)}:</strong> ${esc(label(c.field, c.oldValue))} &rarr; ${esc(label(c.field, c.newValue))}</li>`,
  );
  return {
    subject: `[${ticket.projectName}] Ticket aggiornato: ${ticket.title}`,
    html: layout('Ticket aggiornato', '#2563eb', `${ticketLines(ticket)}<ul>${rows.join('')}</ul>`, await ticketButton(ticket)),
  };
}

/** `content` è HTML già ripulito; le immagini richiedono il login, quindi restano nel ticket. */
export async function ticketCommentEmail(ticket: MailTicket, authorName: string, content: string, mention = false): Promise<EmailContent> {
  const body = content.replace(/<img\b[^>]*>/gi, '<em>[immagine nel ticket]</em>');
  return {
    subject: mention
      ? `[${ticket.projectName}] ${authorName} ti ha menzionato: ${ticket.title}`
      : `[${ticket.projectName}] Nuovo commento su: ${ticket.title}`,
    html: layout(
      mention ? 'Sei stato menzionato' : 'Nuovo commento',
      '#2563eb',
      `${ticketLines(ticket)}<p><strong>${esc(authorName)}</strong> ha scritto:</p>
       <div style="border-left:3px solid #cbd5e1;padding-left:12px;margin:12px 0">${body}</div>`,
      await ticketButton(ticket),
    ),
  };
}

export async function slaEmail(ticket: MailTicket, deadline: Date, expired: boolean): Promise<EmailContent> {
  const when = deadline.toLocaleString('it-IT', { timeZone: 'Europe/Rome' });
  return {
    subject: `[${ticket.projectName}] SLA ${expired ? 'scaduta' : 'in scadenza'}: ${ticket.title}`,
    html: layout(
      expired ? 'SLA scaduta' : 'SLA in scadenza',
      expired ? '#dc2626' : '#d97706',
      `${ticketLines(ticket)}<p><strong>Scadenza:</strong> ${when}</p>`,
      await ticketButton(ticket),
    ),
  };
}

export async function weeklyReportEmail(
  adminName: string,
  stats: { totalTickets: number; openTickets: number; resolvedTickets: number; slaBreaches: number },
): Promise<EmailContent> {
  return {
    subject: 'GISdesk - Report settimanale',
    html: layout(
      'Report settimanale',
      '#2563eb',
      `<p>Ciao ${esc(adminName)}, ecco il riepilogo della settimana:</p>
       <ul>
         <li><strong>Ticket nuovi:</strong> ${stats.totalTickets}</li>
         <li><strong>Ticket aperti:</strong> ${stats.openTickets}</li>
         <li><strong>Ticket risolti:</strong> ${stats.resolvedTickets}</li>
         <li><strong>Violazioni SLA:</strong> ${stats.slaBreaches}</li>
       </ul>`,
      { url: `${await getFrontendUrl()}/analytics`, label: 'Apri le statistiche' },
    ),
  };
}

export async function passwordResetEmail(name: string, token: string, minutes: number): Promise<EmailContent> {
  return {
    subject: 'GISdesk - Reimposta la password',
    html: layout(
      'Reimposta la password',
      '#4f46e5',
      `<p>Ciao ${esc(name)}, abbiamo ricevuto una richiesta di reimpostare la tua password.</p>
       <p>Il link vale ${minutes} minuti e si può usare una volta sola. Se non l'hai chiesto tu, ignora questa email.</p>`,
      // Il token sta nel frammento (#): non finisce nei log dei server
      { url: `${await getFrontendUrl()}/reset-password#${token}`, label: 'Scegli una nuova password' },
    ),
  };
}
