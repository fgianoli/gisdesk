import api from '../api/client';

const MAX_UPLOAD_MB = 20; // come nel backend (middleware/upload.ts)

const OPENABLE = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf', 'text/plain'];

/** Formati che il browser sa mostrare come anteprima (HEIC escluso). */
export const isPreviewableImage = (mimetype: string) =>
  mimetype.startsWith('image/') && OPENABLE.includes(mimetype);

/** Scarica il file passando dal client API, che aggiunge il token: un link diretto non lo invia. */
export async function fetchFile(url: string): Promise<Blob> {
  const res = await api.get(url, { responseType: 'blob' });
  return res.data;
}

export async function openAttachment(url: string, name: string, mimetype: string) {
  // La scheda va aperta subito, dentro il click, altrimenti il browser la blocca come popup
  const tab = OPENABLE.includes(mimetype) ? window.open('', '_blank') : null;
  try {
    const objectUrl = URL.createObjectURL(await fetchFile(url));
    if (tab) {
      tab.location.href = objectUrl;
    } else {
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  } catch (err: any) {
    tab?.close();
    alert(err.response?.status === 404 ? `"${name}" non è più presente sul server` : `Impossibile aprire "${name}"`);
  }
}

const isInlineImage = (img: HTMLImageElement) => /^data:image\//i.test(img.getAttribute('src') || '');

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

export const hasInlineImages = (html: string) =>
  Array.from(parse(html).querySelectorAll('img')).some(isInlineImage);

/**
 * Gli screenshot incollati nell'editor sono base64 dentro il testo e superano i limiti di lunghezza.
 * Li trasforma in file da caricare come allegati, lasciando nel testo un richiamo al nome.
 */
export function extractInlineImages(html: string): { html: string; files: File[] } {
  const doc = parse(html);
  const images = Array.from(doc.querySelectorAll('img')).filter(isInlineImage);
  if (images.length === 0) return { html, files: [] };

  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const files = images.flatMap((img, i) => {
    const match = /^data:(image\/([\w.+-]+));base64,(.+)$/is.exec(img.getAttribute('src')!);
    if (!match) return [];
    const [, type, subtype, data] = match;
    const name = `screenshot-${stamp}-${i + 1}.${subtype === 'jpeg' ? 'jpg' : subtype}`;
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const note = doc.createElement('em');
    note.textContent = `[Immagine allegata: ${name}]`;
    // L'editor può mettere l'immagine fuori dai paragrafi
    if (img.parentElement === doc.body) {
      const p = doc.createElement('p');
      p.appendChild(note);
      img.replaceWith(p);
    } else {
      img.replaceWith(note);
    }
    return [new File([bytes], name, { type })];
  });
  return { html: doc.body.innerHTML, files };
}

/** Carica i file uno alla volta e restituisce l'elenco di quelli non riusciti, con il motivo. */
export async function uploadTicketFiles(ticketId: string, files: File[]): Promise<string[]> {
  const failures: string[] = [];
  for (const file of files) {
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      failures.push(`${file.name}: file troppo grande (massimo ${MAX_UPLOAD_MB} MB)`);
      continue;
    }
    const formData = new FormData();
    formData.append('file', file);
    try {
      await api.post(`/tickets/${ticketId}/attachments`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
    } catch (err: any) {
      failures.push(`${file.name}: ${err.response?.data?.error || 'errore nel caricamento'}`);
    }
  }
  return failures;
}

export function reportUploadFailures(failures: string[]) {
  if (failures.length > 0) {
    alert(`Questi file non sono stati allegati:\n\n${failures.map((f) => `• ${f}`).join('\n')}`);
  }
}
