import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.ico', 'apple-touch-icon.png'],
      manifest: {
        name: 'LexFlow',
        short_name: 'LexFlow',
        description: 'Workspace de estudo jurídico e automação documental.',
        theme_color: '#111827',
        background_color: '#ffffff',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        lang: 'pt-BR',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // Pré-cache do shell: HTML, JS (incluindo o worker do PDF.js, .mjs), CSS, fontes e ícones.
        globPatterns: ['**/*.{html,js,mjs,css,woff,woff2,ttf,otf,ico,png,svg,webmanifest}'],
        // O bundle com pdfjs/docx/pdfmake pode passar do padrão de 2 MiB.
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        // Navegação (SPA) volta para o index.html em cache quando está offline...
        navigateFallback: 'index.html',
        // ...mas nunca para rotas de API.
        navigateFallbackDenylist: [/^\/api\//],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        // Sem runtimeCaching para /api/*: as chamadas (POST e GET) vão sempre à rede.
        // O Workbox também não faz cache de POST por padrão.
      },
      devOptions: {
        // Para testar o offline use `npm run build && npm run preview`.
        enabled: false,
      },
    }),
  ],
});
