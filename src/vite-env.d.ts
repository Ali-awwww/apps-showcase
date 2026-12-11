/// <reference types="vite/client" />

// SPEC-DELUSER-FIX2 §5 slice 4 — build stamp, injected by Vite
// (vite.config.ts `define`). Under bun test / plain tsx there is no
// Vite define, so call sites must guard with `typeof` and fall back
// to 'dev' — never reference these bare.
declare const __APP_BUILD_VERSION__: string;
declare const __APP_BUILD_TIME__: string;
