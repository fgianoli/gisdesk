import { useState } from 'react';
import { Upload, X } from 'lucide-react';
import api from '../api/client';

const EXAMPLE = '\uFEFFprogetto;titolo;descrizione;priorita;stato;tipo\nNome del progetto;Titolo del ticket;Testo della richiesta;Media;Aperto;Standard\n';

export default function CsvImportModal({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ imported: number; errors: string[] } | null>(null);

  const downloadExample = () => {
    const url = URL.createObjectURL(new Blob([EXAMPLE], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'esempio-ticket.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const submit = async () => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await api.post('/import/tickets', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      setResult(res.data);
      if (res.data.imported > 0) onImported();
    } catch (err: any) {
      setError(err.response?.data?.error || "Errore durante l'importazione");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold">Importa ticket da CSV</h2>
          <button onClick={onClose} aria-label="Chiudi"><X className="w-5 h-5 text-gray-400" /></button>
        </div>

        {result ? (
          <div className="space-y-3 text-sm">
            <p className="font-medium text-gray-900">{result.imported} ticket importati.</p>
            {result.errors.length > 0 && (
              <div className="bg-red-50 border border-red-200 text-red-700 rounded p-3 max-h-60 overflow-y-auto">
                <p className="font-medium mb-1">{result.errors.length} righe non importate:</p>
                <ul className="list-disc pl-4 space-y-0.5">{result.errors.map((e) => <li key={e}>{e}</li>)}</ul>
              </div>
            )}
            <button onClick={onClose} className="w-full bg-blue-600 text-white py-2 rounded text-sm font-medium">Chiudi</button>
          </div>
        ) : (
          <div className="space-y-4 text-sm text-gray-600">
            <p>
              Colonne obbligatorie: <strong>progetto</strong> (nome o ID) e <strong>titolo</strong>. Facoltative: descrizione,
              priorita, stato, tipo. Il separatore può essere punto e virgola o virgola.
            </p>
            <button onClick={downloadExample} className="text-blue-600 hover:underline">Scarica un file di esempio</button>
            <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] || null)} className="block w-full text-sm" />
            <p className="text-xs text-gray-400">L'importazione non invia email né notifiche.</p>
            {error && <p className="text-red-600">{error}</p>}
            <button onClick={submit} disabled={!file || busy}
              className="w-full flex items-center justify-center gap-2 bg-blue-600 text-white py-2 rounded hover:bg-blue-700 disabled:opacity-50 font-medium">
              <Upload className="w-4 h-4" /> {busy ? 'Importazione...' : 'Importa'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
