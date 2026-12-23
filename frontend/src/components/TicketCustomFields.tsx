import { useEffect, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import api from '../api/client';
import { CustomField, CustomFieldValue } from '../types';

const show = (field: CustomField, value: string) => {
  if (!value) return '—';
  if (field.fieldType === 'BOOLEAN') return value === 'true' ? 'Sì' : 'No';
  if (field.fieldType === 'DATE') return value.split('-').reverse().join('/');
  return value;
};

/** Campi personalizzati del progetto, compilati per questo ticket. Se il progetto non ne ha, non mostra nulla. */
export default function TicketCustomFields({ ticketId, projectId, canEdit }: { ticketId: string; projectId: string; canEdit: boolean }) {
  const [fields, setFields] = useState<CustomField[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    Promise.all([
      api.get<CustomField[]>(`/custom-fields/project/${projectId}`),
      api.get<CustomFieldValue[]>(`/custom-fields/ticket/${ticketId}`),
    ]).then(([f, v]) => {
      setFields(f.data);
      setValues(Object.fromEntries(v.data.map((x) => [x.customFieldId, x.value || ''])));
    }).catch(() => {});
  }, [ticketId, projectId]);

  if (fields.length === 0) return null;

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await api.post(`/custom-fields/ticket/${ticketId}/values`, {
        values: fields.map((f) => ({ customFieldId: f.id, value: draft[f.id] || '' })),
      });
      setValues(draft);
      setDraft(null);
    } catch (err: any) {
      alert(err.response?.data?.error || 'Errore durante il salvataggio');
    } finally {
      setSaving(false);
    }
  };

  const input = (field: CustomField) => {
    const props = {
      id: `cf-${field.id}`,
      value: draft![field.id] || '',
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setDraft({ ...draft!, [field.id]: e.target.value }),
      className: 'w-full border rounded px-2 py-1.5 text-sm',
    };
    if (field.fieldType === 'SELECT' || field.fieldType === 'BOOLEAN') {
      const options = field.fieldType === 'BOOLEAN'
        ? [['true', 'Sì'], ['false', 'No']]
        : (field.options || '').split(',').map((o) => o.trim()).filter(Boolean).map((o) => [o, o]);
      return (
        <select {...props}>
          <option value="">—</option>
          {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      );
    }
    const type = field.fieldType === 'NUMBER' ? 'number' : field.fieldType === 'DATE' ? 'date' : 'text';
    return <input {...props} type={type} step="any" />;
  };

  return (
    <div className="bg-white rounded-lg shadow p-6 mb-4">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-medium text-gray-900 flex items-center gap-2"><SlidersHorizontal className="w-4 h-4" /> Dati aggiuntivi</h3>
        {canEdit && !draft && (
          <button onClick={() => setDraft(values)} className="px-3 py-1.5 text-sm bg-gray-100 rounded hover:bg-gray-200">Modifica</button>
        )}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
        {fields.map((field) => (
          <div key={field.id}>
            <label htmlFor={`cf-${field.id}`} className="block text-xs font-medium text-gray-500 mb-1">
              {field.name}{field.required && ' *'}
            </label>
            {draft ? input(field) : <p className="text-gray-900 break-words">{show(field, values[field.id] || '')}</p>}
          </div>
        ))}
      </div>
      {draft && (
        <div className="flex gap-2 mt-4">
          <button onClick={save} disabled={saving} className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50">
            {saving ? 'Salvataggio...' : 'Salva'}
          </button>
          <button onClick={() => setDraft(null)} className="px-3 py-1.5 text-sm bg-gray-200 rounded hover:bg-gray-300">Annulla</button>
        </div>
      )}
    </div>
  );
}
