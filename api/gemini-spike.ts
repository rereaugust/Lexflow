const GEMINI_TIMEOUT_MS = 25000;
const TEXT_MODEL = 'gemini-3.5-flash-lite';
const EMBED_MODEL = 'gemini-embedding-001';

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY não configurada na Vercel.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { mode, text, imageBase64, mimeType } = body;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

    if (mode === 'embedding') {
      const url = `https://googleapis.com{EMBED_MODEL}:embedContent`;
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          content: { parts: [{ text: text || 'Princípio da anterioridade tributária na CF/88.' }] },
          outputDimensionality: 768,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const data = await response.json();
      if (!response.ok) return res.status(response.status).json({ error: data.error?.message || 'Erro no embedding' });

      const values = data.embedding?.values || [];
      return res.status(200).json({
        dimensions: values.length,
        preview: values.slice(0, 5),
      });
    }

    if (mode === 'json') {
      const url = `https://googleapis.com{TEXT_MODEL}:generateContent`;
      const promptText =
        text ||
        'Analise o trecho: Art. 150, III, b da CF/88 veda cobrar tributos no mesmo exercício financeiro em que haja sido publicada a lei que os instituiu ou aumentou.';

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Retorne exclusivamente um objeto JSON com as chaves "resumo" (string), "artigos_citados" (array de strings) e "tese_principal" (string) para o texto:\n\n${promptText}`,
                },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
          },
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const data = await response.json();
      if (!response.ok) return res.status(response.status).json({ error: data.error?.message || 'Erro no JSON' });

      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
      return res.status(200).json({ result: JSON.parse(rawText) });
    }

    if (mode === 'ocr') {
      if (!imageBase64) {
        clearTimeout(timer);
        return res.status(400).json({ error: 'Nenhuma imagem enviada.' });
      }

      const cleanBase64 = imageBase64.replace(/^data:[^;]+;base64,/, '');
      const url = `https://googleapis.com{TEXT_MODEL}:generateContent`;

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: 'Transcreva fielmente todo o texto visível nesta imagem, preservando parágrafos.' },
                {
                  inlineData: {
                    mimeType: mimeType || 'image/jpeg',
                    data: cleanBase64,
                  },
                },
              ],
            },
          ],
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const data = await response.json();
      if (!response.ok) return res.status(response.status).json({ error: data.error?.message || 'Erro no OCR' });

      const transcription = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      return res.status(200).json({ text: transcription });
    }

    clearTimeout(timer);
    return res.status(400).json({ error: 'Modo inválido. Use embedding, json ou ocr.' });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Erro interno no servidor' });
  }
}
