import { useState } from 'react';

export default function App() {
  const [status, setStatus] = useState('Aguardando teste...');

  const testarCompartilhamento = async () => {
    try {
      const conteudo = 'Teste de exportacao LexFlow - Sprint 0 (Spike 7.5)';
      const arquivo = new File([conteudo], 'teste-lexflow.txt', {
        type: 'text/plain',
      });

      if (navigator.canShare && navigator.canShare({ files: [arquivo] })) {
        await navigator.share({
          files: [arquivo],
          title: 'Teste LexFlow',
          text: 'Validando Web Share API no Android',
        });
        setStatus('APROVADO: Menu de compartilhamento aberto com sucesso!');
      } else {
        setStatus('RESSALVA: Este navegador nao suporta compartilhamento direto de arquivos (usar download padrao como fallback).');
      }
    } catch (erro) {
      if ((erro as Error).name === 'AbortError') {
        setStatus('APROVADO: Menu abriu e voce cancelou o envio.');
      } else {
        setStatus(`ERRO: ${(erro as Error).message}`);
      }
    }
  };

  return (
    <main style={{ padding: '2rem', fontFamily: 'sans-serif', maxWidth: '500px' }}>
      <h1>LexFlow — Spike 7.5</h1>
      <p>Teste de compartilhamento nativo no celular (Web Share API).</p>
      <button
        onClick={testarCompartilhamento}
        style={{
          padding: '12px 20px',
          fontSize: '16px',
          backgroundColor: '#111',
          color: '#fff',
          border: 'none',
          borderRadius: '8px',
          cursor: 'pointer',
          marginTop: '1rem',
        }}
      >
        Testar Compartilhamento (Android)
      </button>
      <p style={{ marginTop: '1.5rem', fontWeight: 'bold' }}>{status}</p>
    </main>
  );
}
