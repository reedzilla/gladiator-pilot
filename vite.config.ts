import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import fs from 'node:fs';

import path from 'node:path';

// Windows build workaround: esbuild.exe fails to delete its own large-payload temp
// files under %LOCALAPPDATA%\Temp on some machines (DeleteFile -> ACCESS_DENIED,
// deterministic; node's fs.unlink there is fine). Redirecting TMP/TEMP to a
// workspace-local .tmp directory makes `npm run build` reliable — the esbuild
// service inherits this environment when it spawns. See .gitignore (.tmp/).
if (process.platform === 'win32') {
  const localTmp = `${process.cwd()}\\.tmp`;
  fs.mkdirSync(localTmp, { recursive: true });
  process.env.TMP = localTmp;
  process.env.TEMP = localTmp;
}

function stampServiceWorkerPlugin() {
  return {
    name: 'stamp-service-worker',
    apply: 'build' as const,
    closeBundle() {
      const swPath = path.resolve(process.cwd(), 'dist', 'sw.js');
      if (!fs.existsSync(swPath)) return;
      const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
      const raw = fs.readFileSync(swPath, 'utf8');
      const stamped = raw.replace(
        /const CACHE_NAME = 'gladiator-pilot-[^']+';/,
        `const CACHE_NAME = 'gladiator-pilot-${stamp}';`
      );
      fs.writeFileSync(swPath, stamped, 'utf8');
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    stampServiceWorkerPlugin(),
    ...(mode === 'https' ? [basicSsl()] : []),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-dexie': ['dexie'],
          'vendor-icons': ['lucide-react'],
        },
      },
    },
  },
  server: {
    port: 5180,
    host: true,
  },
}));
