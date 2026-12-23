import sanitizeHtml from 'sanitize-html';

/** Ripulisce l'HTML dell'editor lasciando solo la formattazione che l'editor può produrre. */
export function sanitizeRichText(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
      'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'u', 's',
      'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'a', 'img', 'span', 'div',
    ],
    allowedAttributes: {
      a: ['href', 'target', 'rel'],
      // data-attachment-id: screenshot salvato tra gli allegati e mostrato nel testo
      img: ['src', 'alt', 'title', 'data-attachment-id'],
      ol: ['start'],
      code: ['class'],
      '*': ['style'],
    },
    allowedStyles: {
      '*': {
        color: [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%]+\)$/i, /^[a-z]+$/i],
        'text-align': [/^(left|center|right|justify)$/],
      },
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https', 'data'] },
  });
}
