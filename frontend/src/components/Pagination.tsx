import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onChange: (page: number) => void;
}

export default function Pagination({ page, pageSize, total, onChange }: PaginationProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0) return null;
  const button = 'flex items-center gap-1 px-3 py-2 border rounded-lg bg-white text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-40';
  return (
    <nav className="flex items-center justify-between gap-3 mt-4" aria-label="Pagine">
      <span className="text-xs text-gray-500">
        {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} di {total}
      </span>
      {pages > 1 && (
        <div className="flex items-center gap-2">
          <button onClick={() => onChange(page - 1)} disabled={page <= 1} className={button} aria-label="Pagina precedente">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-sm text-gray-600 whitespace-nowrap">{page} / {pages}</span>
          <button onClick={() => onChange(page + 1)} disabled={page >= pages} className={button} aria-label="Pagina successiva">
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </nav>
  );
}
