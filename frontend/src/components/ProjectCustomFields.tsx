import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import api from '../api/client';
import { CustomField } from '../types';

const TYPES: Record<CustomField['fieldType'], string> = {
  TEXT: 'Testo', NUMBER: 'Numero', DATE: 'Data', SELECT: 'Scelta da elenco', BOOLEAN: 'Sì / No',
};
const EMPTY = { name: '', fieldType: 'TEXT' as CustomField['fieldType'], required: false, options: '' };

/** Gestione dei campi personalizzati di un progetto (solo admin). */
export default function ProjectCustomFields({ projectId }: { projectId: string }) {
  const [fields, setFields] = useState<CustomField[]>([]);
  const [form, setForm] = useState(EMPTY);

  const load = useCallback(() => {
    api.get<CustomField[]>(`/custom-fields/project/${projectId}`).then((r) => setFields(r.data)).catch(() => {});
  }, [projectId]);
  useEffect(load, [load]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/custom-fields', { projectId, ...form, options: form.fieldType === 'SELECT' ? form.options : null });
      setForm(EMPTY);
      load();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Errore durante il salvataggio');
    }
  };

  const remove = async (field: CustomField) => {
    if (!confirm(`Eliminare il campo "${field.name}"? Si perdono anche i valori già inseriti nei ticket.`)) return;
    try {
      await api.delete(`/custom-fields/${field.id}`);
      load();
    } catch {
      alert("Errore durante l'eliminazione");
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      <p className="text-sm text-gray-500">Questi campi compaiono in ogni ticket del progetto, nella sezione "Dati aggiuntivi".</p>

      {fields.length > 0 && (
        <ul className="bg-white rounded-lg border divide-y">
          {fields.map((field) => (
            <li key={field.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-900">{field.name}{field.required && ' *'}</p>
                <p className="text-xs text-gray-500 break-words">{TYPES[field.fieldType]}{field.options ? `: ${field.options}` : ''}</p>
              </div>
              <button onClick={() => remove(field)} className="p-2 text-gray-400 hover:text-red-600" aria-label={`Elimina ${field.name}`}>
                <Trash2 className="w-4 h-4" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={add} className="bg-white rounded-lg border p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input required placeholder="Nome del campo" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
            className="border rounded px-3 py-2 text-sm" />
          <select value={form.fieldType} onChange={(e) => setForm({ ...form, fieldType: e.target.value as CustomField['fieldType'] })}
            className="border rounded px-3 py-2 text-sm">
            {Object.entries(TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        {form.fieldType === 'SELECT' && (
          <input required placeholder="Scelte separate da virgola, es. Hardware, Software, Rete" value={form.options}
            onChange={(e) => setForm({ ...form, options: e.target.value })} className="w-full border rounded px-3 py-2 text-sm" />
        )}
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-2 text-sm text-gray-600">
            <input type="checkbox" checked={form.required} onChange={(e) => setForm({ ...form, required: e.target.checked })} /> Obbligatorio
          </label>
          <button type="submit" className="flex items-center gap-1 px-4 py-2 bg-blue-600 text-white rounded text-sm hover:bg-blue-700">
            <Plus className="w-4 h-4" /> Aggiungi
          </button>
        </div>
      </form>
    </div>
  );
}
