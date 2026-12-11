import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

// SPEC-DELUSER-FIX2 §5 slice 4 — build stamp: git SHA + build time.
// Stamped into the app (define) and into the service-worker cache
// name (closeBundle rewrite of dist/sw.js), so a live check can prove
// which bundle a phone is running. Falls back to 'dev' when git is
// unavailable (e.g. a source tarball without .git).
function buildVersion(): string {
  try {
    const sha = execSync('git rev-parse --short HEAD', {
      encoding: 'utf-8',
    }).trim();
    if (sha) return sha;
  } catch {
    // Fall through to 'dev'.
  }
  return 'dev';
}

export default defineConfig(() => {
  const isGitHubActions = process.env.GITHUB_ACTIONS === 'true';
  const appBuildVersion = buildVersion();
  const appBuildTime = new Date().toISOString();

  return {
    base: isGitHubActions ? '/apps-showcase/' : '/',
    define: {
      __APP_BUILD_VERSION__: JSON.stringify(appBuildVersion),
      __APP_BUILD_TIME__: JSON.stringify(appBuildTime),
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // SPEC-DELUSER-FIX2 §5 slice 4 — version the service-worker
      // cache name per build: public/sw.js carries the
      // __BUILD_VERSION__ placeholder (it is copied verbatim, never
      // processed), and this plugin stamps the real version into
      // dist/sw.js so the next deploy retires the old cache.
      {
        name: 'inject-sw-build-version',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const swPath = path.resolve(import.meta.dirname, 'dist', 'sw.js');
          if (fs.existsSync(swPath)) {
            const content = fs.readFileSync(swPath, 'utf-8');
            fs.writeFileSync(
              swPath,
              content.replaceAll('__BUILD_VERSION__', appBuildVersion)
            );
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
