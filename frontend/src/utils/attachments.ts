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

export interface InlineImage {
  /** Scelto qui, così il testo può richiamare l'immagine prima che sia caricata */
  id: string;
  file: File;
}

/** crypto.randomUUID esiste solo su https o localhost. */
const newId = () =>
  crypto.randomUUID?.() ??
  '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16));

/**
 * Le immagini inserite nell'editor sono base64 dentro il testo e superano i limiti di lunghezza.
 * Le trasforma in allegati, lasciando nel testo un richiamo che RichTextDisplay mostra al suo posto.
 */
export function extractInlineImages(html: string): { html: string; images: InlineImage[] } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const images: InlineImage[] = [];
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const match = /^data:(image\/([\w.+-]+));base64,(.+)$/is.exec(img.getAttribute('src') || '');
    if (!match) continue;
    const [, type, subtype, data] = match;
    const id = newId();
    const name = `immagine-${stamp}-${images.length + 1}.${subtype === 'jpeg' ? 'jpg' : subtype}`;
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    images.push({ id, file: new File([bytes], name, { type }) });

    const ref = doc.createElement('img');
    ref.setAttribute('data-attachment-id', id);
    ref.setAttribute('alt', name);
    img.replaceWith(ref);
  }
  return { html: images.length ? doc.body.innerHTML : html, images };
}

const MAX_IMAGE_SIDE = 2560;

/** Legge un'immagine per l'editor, riducendo le foto molto grandi (tipiche del telefono). */
export async function readImageForEditor(file: File): Promise<string> {
  let blob: Blob = file;
  if (file.size > 1.5 * 1024 * 1024 && file.type !== 'image/gif') {
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const reduced = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      if (reduced && reduced.size < file.size) blob = reduced;
    } catch { /* si usa l'originale */ }
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

interface UploadOptions {
  images?: InlineImage[];
  files?: File[];
  /** Visibile solo agli amministratori */
  isInternal?: boolean;
}

/** Carica i file uno alla volta e restituisce l'elenco di quelli non riusciti, con il motivo. */
export async function uploadTicketFiles(ticketId: string, { images = [], files = [], isInternal }: UploadOptions): Promise<string[]> {
  const failures: string[] = [];
  const queue: { id?: string; file: File }[] = [...images, ...files.map((file) => ({ file }))];
  for (const { id, file } of queue) {
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      failures.push(`${file.name}: file troppo grande (massimo ${MAX_UPLOAD_MB} MB)`);
      continue;
    }
    const formData = new FormData();
    if (id) formData.append('id', id);
    if (isInternal) formData.append('isInternal', 'true');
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
