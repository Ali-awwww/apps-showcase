import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// SPEC-D1 S10: the client migration deletes the Firestore SDK entirely —
// every chat read/write goes through the API (src/services/apiClient)
// and only Firebase Auth remains. These pins fail loudly if any
// Firestore import creeps back in.

function listSrcFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...listSrcFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const SRC_DIR = new URL('../src', import.meta.url).pathname;

describe('zero Firestore in the client (SPEC-D1 S10)', () => {
  test('no src file imports firebase/firestore', () => {
    const offenders = listSrcFiles(SRC_DIR).filter((file) =>
      readFileSync(file, 'utf8').includes('firebase/firestore')
    );
    expect(offenders).toEqual([]);
  });

  test('firebase.ts exports no db handle and runs no connection test', () => {
    const src = readFileSync(join(SRC_DIR, 'lib/firebase.ts'), 'utf8');
    expect(src).not.toContain('getFirestore');
    expect(src).not.toContain('export const db');
    expect(src).not.toContain('testConnection');
    expect(src).not.toContain('handleFirestoreError');
    expect(src).not.toContain('OperationType');
    // Auth stays on Firebase.
    expect(src).toContain('getAuth');
    expect(src).toContain('export const auth');
  });

  test('no src file imports a db handle from ../lib/firebase', () => {
    const offenders = listSrcFiles(SRC_DIR).filter((file) => {
      const src = readFileSync(file, 'utf8');
      return /import\s*\{[^}]*\bdb\b[^}]*\}\s*from\s*['"]\.\.\/lib\/firebase['"]/.test(
        src
      );
    });
    expect(offenders).toEqual([]);
  });
});
