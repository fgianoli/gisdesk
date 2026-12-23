import crypto from 'crypto';
import { PrismaClient, Webhook } from '@prisma/client';

const prisma = new PrismaClient();

export type WebhookEvent = 'ticket.created' | 'ticket.updated' | 'ticket.closed' | 'comment.created' | 'sla.warning';

/** Consegna a un webhook e restituisce il codice HTTP ricevuto; lancia un errore se non risponde. */
export async function deliverWebhook(hook: Webhook, event: string, data: object): Promise<number> {
  const body = JSON.stringify({ event, timestamp: new Date().toISOString(), data });
  const res = await fetch(hook.url, {
    method: 'POST',
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    headers: {
      'Content-Type': 'application/json',
      'X-GISdesk-Event': event,
      ...(hook.secret
        ? { 'X-GISdesk-Signature': 'sha256=' + crypto.createHmac('sha256', hook.secret).update(body).digest('hex') }
        : {}),
    },
  });
  await res.body?.cancel();
  return res.status;
}

/** Avvisa tutti i webhook attivi iscritti all'evento. Non lancia mai errori. */
export async function fireWebhooks(event: WebhookEvent, projectId: string, data: object): Promise<void> {
  try {
    const hooks = await prisma.webhook.findMany({ where: { active: true, OR: [{ projectId }, { projectId: null }] } });
    await Promise.all(
      hooks
        .filter((hook) => hook.events.split(',').map((e) => e.trim()).includes(event))
        .map((hook) =>
          deliverWebhook(hook, event, data)
            .then((status) => { if (status >= 300) console.error(`[WEBHOOK] ${hook.name}: risposta ${status}`); })
            .catch((err) => console.error(`[WEBHOOK] ${hook.name}: ${err.message}`)),
        ),
    );
  } catch (err: any) {
    console.error('[WEBHOOK]', err.message);
  }
}
