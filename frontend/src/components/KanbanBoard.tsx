import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  DndContext, DragEndEvent, DragOverlay, MouseSensor, TouchSensor, pointerWithin,
  useDraggable, useDroppable, useSensor, useSensors,
} from '@dnd-kit/core';
import api from '../api/client';
import { Ticket } from '../types';

type Status = Ticket['status'];

const COLUMNS: { status: Status; label: string; color: string }[] = [
  { status: 'OPEN', label: 'Aperto', color: 'border-blue-300 bg-blue-50' },
  { status: 'IN_PROGRESS', label: 'In Corso', color: 'border-indigo-300 bg-indigo-50' },
  { status: 'WAITING', label: 'In Attesa', color: 'border-yellow-300 bg-yellow-50' },
  { status: 'RESOLVED', label: 'Risolto', color: 'border-green-300 bg-green-50' },
  { status: 'CLOSED', label: 'Chiuso', color: 'border-gray-300 bg-gray-50' },
];

const PAGE_SIZE = 25;

interface ColumnData {
  items: Ticket[];
  total: number;
  page: number;
}

interface KanbanBoardProps {
  /** Filtri dell'elenco, stato escluso */
  params: Record<string, string>;
  priorityColors: Record<string, string>;
}

function Card({ ticket, priorityColors }: { ticket: Ticket; priorityColors: Record<string, string> }) {
  const navigate = useNavigate();
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: ticket.id, data: { ticket } });
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onClick={() => navigate(`/tickets/${ticket.id}`)}
      className={`bg-white rounded-lg p-3 shadow-sm border border-gray-100 cursor-pointer hover:shadow-md select-none ${isDragging ? 'opacity-40' : ''}`}
      style={{ WebkitTouchCallout: 'none' }}
    >
      <p className="text-sm font-medium text-gray-900 mb-2 leading-tight break-words">{ticket.title}</p>
      <p className="text-xs text-gray-500 mb-2">{ticket.project?.name}</p>
      <div className="flex items-center justify-between gap-2">
        <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${priorityColors[ticket.priority]}`}>
          {ticket.priority === 'FEATURE_REQUEST' ? 'Feature' : ticket.priority}
        </span>
        {ticket.assignee && <span className="text-xs text-gray-500 truncate">{ticket.assignee.name}</span>}
      </div>
    </div>
  );
}

function Column({ status, label, color, data, onMore, priorityColors }: {
  status: Status; label: string; color: string; data?: ColumnData; onMore: () => void; priorityColors: Record<string, string>;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const remaining = data ? data.total - data.items.length : 0;
  return (
    <div ref={setNodeRef} className={`flex-shrink-0 w-64 rounded-lg border-2 ${color} flex flex-col ${isOver ? 'ring-2 ring-blue-400' : ''}`}>
      <div className="px-3 py-2 border-b border-current border-opacity-20 flex items-center justify-between">
        <span className="font-semibold text-sm text-gray-700">{label}</span>
        <span className="text-xs text-gray-500">{data?.total ?? '…'}</span>
      </div>
      <div className="flex-1 p-2 space-y-2 overflow-y-auto max-h-[70vh] min-h-24">
        {data?.items.map((t) => <Card key={t.id} ticket={t} priorityColors={priorityColors} />)}
        {data && data.total === 0 && <p className="text-xs text-gray-400 text-center py-4">Vuoto</p>}
        {remaining > 0 && (
          <button onClick={onMore} className="w-full text-xs text-blue-600 hover:underline py-2">
            Mostra altri ({remaining})
          </button>
        )}
      </div>
    </div>
  );
}

export default function KanbanBoard({ params, priorityColors }: KanbanBoardProps) {
  const [columns, setColumns] = useState<Partial<Record<Status, ColumnData>>>({});
  const [active, setActive] = useState<Ticket | null>(null);
  // Sul telefono si trascina tenendo premuto, così lo scorrimento resta libero
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  );
  const key = JSON.stringify(params);

  const load = useCallback(async (status: Status, page: number) => {
    const res = await api.get('/tickets', { params: { ...JSON.parse(key), status, page, pageSize: PAGE_SIZE } });
    return res.data as { items: Ticket[]; total: number };
  }, [key]);

  const reload = useCallback(async () => {
    const results = await Promise.all(COLUMNS.map(async ({ status }) => {
      const { items, total } = await load(status, 1);
      return [status, { items, total, page: 1 }] as const;
    }));
    return Object.fromEntries(results) as Record<Status, ColumnData>;
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    setColumns({});
    reload().then((data) => { if (!cancelled) setColumns(data); }).catch(() => {});
    return () => { cancelled = true; };
  }, [reload]);

  const loadMore = async (status: Status) => {
    const current = columns[status];
    if (!current) return;
    try {
      const { items, total } = await load(status, current.page + 1);
      // Se nel frattempo un ticket si è spostato, la pagina può contenerne uno già presente
      const known = new Set(current.items.map((t) => t.id));
      setColumns((prev) => ({
        ...prev,
        [status]: { items: [...current.items, ...items.filter((t) => !known.has(t.id))], total, page: current.page + 1 },
      }));
    } catch {
      alert('Errore nel caricamento');
    }
  };

  const handleDragEnd = async ({ active: dragged, over }: DragEndEvent) => {
    setActive(null);
    const ticket = dragged.data.current?.ticket as Ticket | undefined;
    const target = over?.id as Status | undefined;
    if (!ticket || !target || ticket.status === target) return;
    const from = ticket.status;
    setColumns((prev) => ({
      ...prev,
      [from]: { ...prev[from]!, items: prev[from]!.items.filter((t) => t.id !== ticket.id), total: prev[from]!.total - 1 },
      [target]: { ...prev[target]!, items: [{ ...ticket, status: target }, ...prev[target]!.items], total: prev[target]!.total + 1 },
    }));
    try {
      await api.put(`/tickets/${ticket.id}`, { status: target });
    } catch (err: any) {
      alert(err.response?.data?.error || 'Stato non aggiornato');
      reload().then(setColumns).catch(() => {});
    }
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={(e) => setActive((e.active.data.current?.ticket as Ticket) ?? null)}
      onDragCancel={() => setActive(null)}
      onDragEnd={handleDragEnd}
    >
      <div className="flex gap-4 overflow-x-auto pb-4">
        {COLUMNS.map((col) => (
          <Column key={col.status} {...col} data={columns[col.status]} onMore={() => loadMore(col.status)} priorityColors={priorityColors} />
        ))}
      </div>
      <DragOverlay>
        {active && (
          <div className="bg-white rounded-lg p-3 shadow-lg border border-blue-200 w-60 opacity-90">
            <p className="text-sm font-medium text-gray-900">{active.title}</p>
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}
