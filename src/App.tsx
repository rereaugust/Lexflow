import { useState } from 'react';

export default function App() {
  const [status, setStatus] = useState('Selecione um PDF para testar o upload no R2.');
  const [loading, setLoading] = useState(false);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setLoading(true);
    const inicio = performance.now();
    setStatus(`Pedindo URL assinada para "${file.name}" (${(file.size / 1024 / 1024).toFixed(2)} MB)...`);

    try {
      const res = await fetch('/api/r2-presign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, contentType: file.type }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao gerar URL');

      setStatus('Enviando arquivo direto do navegador para o Cloudflare R2...');

      const uploadRes = await fetch(data.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': file.type || 'application/pdf' },
        body: file,
      });

      if (!uploadRes.ok) throw new Error(`Falha no R2: Status ${uploadRes.status}`);

      const tempo = ((performance.now() - inicio) / 1000).toFixed(2);
      setStatus(`APROVADO: Upload concluído em ${tempo}s! Arquivo salvo em: ${data.key}`);
    } catch (err: any) {
      setStatus(`ERRO: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main style={{ padding: '2rem', fontFamily: 'sans-serif', maxWidth: '550px' }}>
      <h1>LexFlow — Spike 7.8 (Upload R2)</h1>
      <p>Teste de envio direto do navegador para o Cloudflare R2 (URL pré-assinada).</p>
      <input
        type="file"
        accept="application/pdf"
        onChange={handleUpload}
        disabled={loading}
        style={{ marginTop: '1rem', display: 'block' }}
      />
      <p style={{ marginTop: '1.5rem', fontWeight: 'bold' }}>{status}</p>
    </main>
  );
}
