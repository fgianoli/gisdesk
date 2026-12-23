import { PrismaClient } from '@prisma/client';
import { onCommentAdded, TicketWithProject } from './ticket-events.service';
import { sanitizeRichText } from './sanitize.service';

const prisma = new PrismaClient();

/** Usato sia dal sito sia dalle risposte via email. */
export async function addComment(ticket: TicketWithProject, userId: string, html: string, isInternal = false) {
  const comment = await prisma.ticketComment.create({
    data: { ticketId: ticket.id, userId, content: sanitizeRichText(html), isInternal },
    include: { user: { select: { id: true, name: true } } },
  });
  onCommentAdded(ticket, comment, comment.user.name);
  return comment;
}
