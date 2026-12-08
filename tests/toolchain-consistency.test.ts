import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

describe('Unified build and package toolchain (Prompt 18)', () => {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const pkg = JSON.parse(
    readFileSync(path.join(rootDir, 'package.json'), 'utf8')
  ) as {
    packageManager?: string;
    scripts?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  test('declares Bun as the official packageManager and keeps bun test script', () => {
    expect(pkg.packageManager).toMatch(/^bun@/);
    expect(pkg.scripts?.test).toContain('bun test');
  });

  test('uses bun.lock as the single lockfile matching package.json esbuild version', () => {
    const bunLockPath = path.join(rootDir, 'bun.lock');
    const npmLockPath = path.join(rootDir, 'package-lock.json');

    expect(existsSync(bunLockPath)).toBe(true);
    expect(existsSync(npmLockPath)).toBe(false);

    const bunLockRaw = readFileSync(bunLockPath, 'utf8');
    const pkgEsbuild = pkg.devDependencies?.esbuild ?? '';
    expect(pkgEsbuild).toBeTruthy();
    expect(bunLockRaw).toContain(`"esbuild": "${pkgEsbuild}"`);
  });

  test('README documents Bun as the official install and build tool', () => {
    const readme = readFileSync(path.join(rootDir, 'README.md'), 'utf8');
    expect(readme).toContain('bun install --frozen-lockfile');
    expect(readme).toContain('bun test');
  });

  test('documents npm as unsupported and forbids package-lock.json returning', () => {
    const readme = readFileSync(path.join(rootDir, 'README.md'), 'utf8');
    expect(readme).toContain('npm غير مدعوم');
    expect(existsSync(path.join(rootDir, 'package-lock.json'))).toBe(false);
  });
});
