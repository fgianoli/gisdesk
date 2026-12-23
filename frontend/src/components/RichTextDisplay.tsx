import { useEffect, useMemo, useRef } from 'react';
import DOMPurify from 'dompurify';
import { fetchFile, openAttachment } from '../utils/attachments';

interface RichTextDisplayProps {
  html: string;
  className?: string;
}

export default function RichTextDisplay({ html, className = '' }: RichTextDisplayProps) {
  const ref = useRef<HTMLDivElement>(null);
  const content = useMemo(
    () => ({ __html: DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'input', 'button'] }) }),
    [html],
  );

  // Le immagini salvate come allegati richiedono il token, quindi si scaricano a parte
  useEffect(() => {
    let cancelled = false;
    const urls: string[] = [];
    ref.current?.querySelectorAll<HTMLImageElement>('img[data-attachment-id]').forEach((img) => {
      const url = `/attachments/${encodeURIComponent(img.dataset.attachmentId!)}`;
      const name = img.alt || 'immagine';
      fetchFile(url)
        .then((blob) => {
          if (cancelled) return;
          const objectUrl = URL.createObjectURL(blob);
          urls.push(objectUrl);
          img.src = objectUrl;
          img.style.cursor = 'zoom-in';
          img.onclick = () => openAttachment(url, name, blob.type);
        })
        .catch(() => {
          if (cancelled) return;
          const note = document.createElement('em');
          note.textContent = `[Immagine non disponibile: ${name}]`;
          img.replaceWith(note);
        });
    });
    return () => {
      cancelled = true;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [content]);

  return <div ref={ref} className={`prose prose-sm max-w-none break-words ${className}`} dangerouslySetInnerHTML={content} />;
}
