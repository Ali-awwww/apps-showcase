// Single source of truth for the assistant's model chain (cycle 7,
// backlog 262). The production Functions endpoint (functions/api/chat.ts)
// and the local dev server (server.ts, run with `tsx server.ts`) used to
// carry separate chains — 2 models vs 6 — so local behaviour could never
// match production. Both now import this one constant.
//
// The chain is deliberately short: at most 2 models × 2 rounds = 4
// Gemini calls per visitor message. The dev server adopts the same
// chain, so what is tested locally is what ships.
export const MODEL_FALLBACK_CHAIN = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
] as const;
