import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { fetchFile, isPreviewableImage, openAttachment } from '../utils/attachments';

interface AttachmentPreviewProps {
  /** Percorso relativo a /api */
  url: string;
  name: string;
  mimetype: string;
}

export default function AttachmentPreview({ url, name, mimetype }: AttachmentPreviewProps) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!isPreviewableImage(mimetype)) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    fetchFile(url)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => { /* resta l'icona */ });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, mimetype]);

  return (
    <button type="button" onClick={() => openAttachment(url, name, mimetype)} title={name} className="block w-full">
      {src ? (
        <img src={src} alt={name} className="w-full h-24 object-cover" />
      ) : (
        <span className="flex flex-col items-center justify-center h-24 text-gray-400 hover:text-blue-600">
          <Download className="w-8 h-8 mb-1" />
          <span className="text-xs text-center px-1 truncate w-full">{name}</span>
        </span>
      )}
    </button>
  );
}
