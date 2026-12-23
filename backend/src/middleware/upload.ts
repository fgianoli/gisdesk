import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { v4 as uuidv4 } from 'uuid';

export const UPLOADS_DIR = process.env.UPLOADS_DIR || '/app/uploads';
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Tenere allineato a client_max_body_size in frontend/nginx.conf (che deve essere maggiore)
export const MAX_UPLOAD_MB = 20;

// Il tipo si ricava dall'estensione: quello dichiarato dal browser cambia da sistema a sistema
// (es. .zip su Windows, .heic quasi ovunque) e non è affidabile.
const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain',
  '.zip': 'application/zip',
};

const extOf = (name: string) => path.extname(name).toLowerCase();

/** Tipo del file ricavato dall'estensione, o undefined se non è ammesso. */
export const allowedMimetype = (name: string): string | undefined => MIME_BY_EXT[extOf(name)];
export const storedFilename = (name: string) => `${uuidv4()}${extOf(name)}`;

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => cb(null, storedFilename(file.originalname)),
  }),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    // multer 1.x legge il nome come latin1: ripristina gli accenti
    file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const mime = allowedMimetype(file.originalname);
    if (!mime) return cb(new Error('UNSUPPORTED_TYPE'));
    file.mimetype = mime;
    cb(null, true);
  },
});

/** Riceve il campo "file" e, se qualcosa non va, risponde con un errore comprensibile. */
export function uploadFile(req: Request, res: Response, next: NextFunction) {
  upload.single('file')(req, res, (err: any) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: `File troppo grande (massimo ${MAX_UPLOAD_MB} MB)` });
    }
    if (err.message === 'UNSUPPORTED_TYPE') {
      return res.status(415).json({
        error: 'Tipo di file non supportato. Ammessi: immagini, PDF, Word, Excel, PowerPoint, TXT, ZIP',
      });
    }
    next(err);
  });
}

export function sendStoredFile(
  res: Response,
  file: { filename: string; originalName: string; mimetype: string },
) {
  const filePath = path.resolve(UPLOADS_DIR, path.basename(file.filename));
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File non trovato' });

  const ascii = file.originalName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const utf8 = encodeURIComponent(file.originalName).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  res.setHeader('Content-Type', file.mimetype);
  res.setHeader('Content-Disposition', `inline; filename="${ascii}"; filename*=UTF-8''${utf8}`);
  res.setHeader('Cache-Control', 'private, no-cache');
  res.sendFile(filePath);
}
