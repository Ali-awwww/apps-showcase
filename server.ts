import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ALLOWED_REPOS, getLatestReleases } from './functions/api/_lib/latest.ts';
import { MODEL_FALLBACK_CHAIN } from './functions/api/_lib/assistant-config.ts';
// Cycle 8, (ح4) 328: the dev server used to mount /api/chat only, so
// /api/releases answered 200 with the SPA page and /api/chat-session
// 404'd locally — the two cycle-7 endpoints could only be tried live
// after publish. Both handlers are imported here and mounted below, so
// local behaviour matches production for them too. Cycle 10, O4/R13:
// /api/latest joins them (same story — SPA page locally until now),
// and GET /api/chat (item 451, quota status) with it. Cycle 16, 488:
// /api/readmes joins them (same story — the client fell back to the
// direct GitHub fetch in dev until now).
import { onRequestGet as releasesOnRequestGet } from './functions/api/releases.ts';
import { onRequestGet as readmesOnRequestGet } from './functions/api/readmes.ts';
import { onRequestGet as latestOnRequestGet } from './functions/api/latest.ts';
import { onRequestPost as roomAttemptOnRequestPost } from './functions/api/room-attempt.ts';
import {
  buildSystemInstruction,
  onRequestGet as chatQuotaOnRequestGet,
} from './functions/api/chat.ts';
import { onRequestPost as chatSessionOnRequestPost } from './functions/api/chat-session.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
// Model chain + repo list: the shared constants (cycle 7, backlog 262).
// HISTORICAL (cycle 16, 6a — annotated, not deleted): this describes
// the cycle-7 dev-server state — it used to carry its own copies, 6
// models (vs 2 in production) and only 6 repos (missing
// sadiq-al-muslim, sibaq and crash-diagnoser), so local behaviour
// could never match production. sadiq-al-muslim and sibaq-al-maalumat
// were retired from the showcase in cycle 15; crash-diagnoser remains
// a live app. Both now come from the same source as functions/api/chat.ts.
const RETRY_DELAYS_MS = [1000, 2000, 4000] as const;

// In-memory KV for the dev server (cycle 8, (ح4) 328): the two mounted
// Functions handlers below expect `env.VISITS_KV` (5-minute release
// cache, chat-session deletes). There is no Cloudflare KV locally, so a
// Map stands in. Honest limit: the dev chat is stateless (it rebuilds
// history from the client's messages each time), so no real session
// entries ever land in this KV — a dev «محادثة جديدة» delete succeeds
// against an empty store. What local mounting proves is the wiring
// (400 on a bad id/repo, 200 + JSON shape otherwise) and the 5-minute
// release cache, not the production session lifecycle.
function createMemoryKv() {
  const store = new Map<string, string>();
  return {
    get: async (key: string): Promise<string | null> =>
      store.get(key) ?? null,
    put: async (key: string, value: string): Promise<void> => {
      store.set(key, value);
    },
    delete: async (key: string): Promise<void> => {
      store.delete(key);
    },
  };
}
const devKv = createMemoryKv();

// Pipe a Functions-style Response through Express unchanged.
async function sendFunctionResponse(
  res: { status: (code: number) => any; setHeader: (k: string, v: string) => void; send: (b: string) => void },
  response: Response
): Promise<void> {
  res.status(response.status);
  response.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  res.send(await response.text());
}

interface ClientChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

interface AppContextSnapshot {
  repo: string;
  name: string;
  category: string;
  githubUrl: string;
  readmeStatus: 'loading' | 'ready' | 'not_found' | 'error';
  readmeExists: boolean;
  readmeUrl: string | null;
  readmeDescription: string | null;
  readmeFeatures: string[];
  readmeInstallUsage: string | null;
  status: 'loading' | 'ready' | 'not_found' | 'error';
  tagName: string | null;
  publishedAt: string | null;
  formattedDate: string | null;
  releaseBody: string | null;
  apkUrl: string | null;
  apkSizeBytes: number | null;
  // Cycle 8, (ح4) 335: the APK download count, like apkSizeBytes below.
  apkDownloadCount: number | null;
  deltaUrl: string | null;
  deltaName: string | null;
  deltaSizeBytes: number | null;
  webUrl: string | null;
  androidScheme: string | null;
  isNew: boolean;
}

const DAILY_QUESTIONS_PER_VISITOR = 20;
const CHAT_SESSION_MAX_TURNS = 20;

function isValidSessionId(value: string): boolean {
  return /^[A-Za-z0-9-]{8,64}$/.test(value);
}

function normalizeClientIp(ip: string): string {
  const trimmed = ip.trim();
  if (!trimmed.includes(':')) {
    return trimmed;
  }
  const head = trimmed.split('::')[0] ?? '';
  const groups = head.split(':').filter((g) => g.length > 0);
  if (groups.length >= 4) {
    return `${groups.slice(0, 4).join(':')}::/64`;
  }
  return trimmed;
}

function getRequestClientIp(req: express.Request): string {
  const cfIp = req.get('cf-connecting-ip')?.trim();
  if (cfIp) return normalizeClientIp(cfIp);
  const xff = req.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (xff) return normalizeClientIp(xff);
  return normalizeClientIp(req.ip || '127.0.0.1');
}

async function loadDevChatSession(sessionId: string): Promise<ClientChatMessage[]> {
  try {
    const raw = await devKv.get(`chat-session:${sessionId}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (t): t is ClientChatMessage =>
          !!t &&
          typeof t === 'object' &&
          ((t as ClientChatMessage).role === 'user' ||
            (t as ClientChatMessage).role === 'assistant') &&
          typeof (t as ClientChatMessage).text === 'string' &&
          (t as ClientChatMessage).text.length > 0
      )
      .map((t) => ({ role: t.role, text: t.text.slice(0, 2000) }))
      .slice(-CHAT_SESSION_MAX_TURNS);
  } catch {
    return [];
  }
}

async function saveDevChatSession(
  sessionId: string,
  turns: ClientChatMessage[]
): Promise<void> {
  await devKv.put(
    `chat-session:${sessionId}`,
    JSON.stringify(turns.slice(-CHAT_SESSION_MAX_TURNS))
  );
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim().slice(0, maxLen);
}

function extractErrorDetails(err: unknown): {
  status: number | null;
  message: string;
} {
  if (!err || typeof err !== 'object') {
    return { status: null, message: String(err ?? 'Unknown error') };
  }
  const maybeErr = err as { status?: unknown; code?: unknown; message?: unknown };
  const status =
    typeof maybeErr.status === 'number'
      ? maybeErr.status
      : typeof maybeErr.code === 'number'
      ? maybeErr.code
      : null;
  const message =
    typeof maybeErr.message === 'string'
      ? maybeErr.message
      : JSON.stringify(err);
  return { status, message };
}

function isModelNotFoundError(err: unknown): boolean {
  const { status, message } = extractErrorDetails(err);
  if (status === 404) {
    return true;
  }
  const msg = message.toLowerCase();
  return (
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('is not supported') ||
    msg.includes('unknown model') ||
    msg.includes('does not exist')
  );
}

function isHighDemandError(err: unknown): boolean {
  const { status, message } = extractErrorDetails(err);
  if (status === 503 || status === 429) {
    return true;
  }
  const msg = message.toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('high demand') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('too many requests')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateChatReply(
  ai: GoogleGenAI,
  model: string,
  systemInstruction: string,
  messages: ClientChatMessage[]
): Promise<string> {
  const history = messages.slice(0, -1).map((m) => ({
    role: m.role === 'assistant' ? ('model' as const) : ('user' as const),
    parts: [{ text: m.text }],
  }));

  const latestMessage = messages[messages.length - 1];

  const chat = ai.chats.create({
    model,
    history,
    config: {
      systemInstruction,
    },
  });

  const response = await chat.sendMessage({
    message: latestMessage.text,
  });

  const replyText = (response.text || '').trim();
  if (!replyText) {
    throw new Error('EMPTY_MODEL_RESPONSE');
  }
  return replyText;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  app.post('/api/chat', async (req, res) => {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error: 'خدمة المساعد غير متاحة حالياً لعدم توفر تهيئة Gemini على الخادم.',
      });
      return;
    }

    const body = req.body as {
      sessionId?: unknown;
      message?: unknown;
      messages?: unknown;
      appsContext?: unknown;
    };

    const rawSessionId =
      typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
    const sessionId = isValidSessionId(rawSessionId) ? rawSessionId : null;

    let sanitizedMessages: ClientChatMessage[] = [];
    if (typeof body?.message === 'string') {
      const userText = sanitizeText(body.message, 2000);
      if (!userText) {
        res.status(400).json({ error: 'يرجى إرسال نص الرسالة بشكل صحيح.' });
        return;
      }
      const previous = sessionId ? await loadDevChatSession(sessionId) : [];
      sanitizedMessages = [...previous, { role: 'user' as const, text: userText }];
    } else if (Array.isArray(body?.messages) && body.messages.length > 0) {
      sanitizedMessages = body.messages
        .slice(-20)
        .map((item) => {
          if (!item || typeof item !== 'object') {
            return null;
          }
          const m = item as { role?: unknown; text?: unknown };
          const role =
            m.role === 'assistant'
              ? ('assistant' as const)
              : m.role === 'user'
              ? ('user' as const)
              : null;
          const text = sanitizeText(m.text, 2000);
          if (!role || !text) {
            return null;
          }
          return { role, text };
        })
        .filter((m): m is ClientChatMessage => m !== null);
    } else {
      res.status(400).json({ error: 'يرجى إرسال نص الرسالة بشكل صحيح.' });
      return;
    }

    if (
      sanitizedMessages.length === 0 ||
      sanitizedMessages[sanitizedMessages.length - 1].role !== 'user'
    ) {
      res.status(400).json({ error: 'يجب أن تنتهي المحادثة برسالة من المستخدم.' });
      return;
    }

    const clientIp = getRequestClientIp(req);
    const today = new Date().toISOString().slice(0, 10);
    const rateKey = `rate:${clientIp}:${today}`;
    const storedUsed = await devKv.get(rateKey);
    const quotaUsed = storedUsed ? parseInt(storedUsed, 10) || 0 : 0;
    if (quotaUsed >= DAILY_QUESTIONS_PER_VISITOR) {
      res.json({
        reply:
          'وصلتَ إلى حد الأسئلة اليومي (20 سؤالاً) في منصة أبو معاذ. يمكنك العودة غداً لمتابعة الأسئلة، وشكراً لتفهمك!',
        rateLimited: true,
        remaining: 0,
      });
      return;
    }

    const rawContext = Array.isArray(body?.appsContext) ? body.appsContext : [];
    const sanitizedContext: AppContextSnapshot[] = rawContext
      .slice(0, 10)
      .map((item) => {
        if (!item || typeof item !== 'object') {
          return null;
        }
        const c = item as Record<string, unknown>;
        const repo = sanitizeText(c.repo, 80);
        if (!ALLOWED_REPOS.has(repo)) {
          return null;
        }
        const statusRaw = c.status;
        const status: AppContextSnapshot['status'] =
          statusRaw === 'ready' ||
          statusRaw === 'not_found' ||
          statusRaw === 'loading' ||
          statusRaw === 'error'
            ? statusRaw
            : 'not_found';

        const readmeStatusRaw = c.readmeStatus;
        const readmeStatus: AppContextSnapshot['readmeStatus'] =
          readmeStatusRaw === 'ready' ||
          readmeStatusRaw === 'not_found' ||
          readmeStatusRaw === 'loading' ||
          readmeStatusRaw === 'error'
            ? readmeStatusRaw
            : 'not_found';

        const readmeFeatures = Array.isArray(c.readmeFeatures)
          ? c.readmeFeatures
              .slice(0, 20)
              .map((f) => sanitizeText(f, 300))
              .filter(Boolean)
          : [];

        return {
          repo,
          name: sanitizeText(c.name, 120),
          category: sanitizeText(c.category, 60),
          githubUrl: `https://github.com/Ali-awwww/${repo}`,
          readmeStatus,
          readmeExists: Boolean(c.readmeExists),
          readmeUrl:
            typeof c.readmeUrl === 'string' && c.readmeUrl.startsWith('https://')
              ? c.readmeUrl.slice(0, 500)
              : null,
          readmeDescription: c.readmeDescription
            ? sanitizeText(c.readmeDescription, 1200)
            : null,
          readmeFeatures,
          readmeInstallUsage: c.readmeInstallUsage
            ? sanitizeText(c.readmeInstallUsage, 2500)
            : null,
          status,
          tagName: c.tagName ? sanitizeText(c.tagName, 100) : null,
          publishedAt: c.publishedAt ? sanitizeText(c.publishedAt, 80) : null,
          formattedDate: c.formattedDate ? sanitizeText(c.formattedDate, 100) : null,
          releaseBody: c.releaseBody ? sanitizeText(c.releaseBody, 2500) : null,
          apkUrl:
            typeof c.apkUrl === 'string' && c.apkUrl.startsWith('https://')
              ? c.apkUrl.slice(0, 500)
              : null,
          apkSizeBytes:
            typeof c.apkSizeBytes === 'number' &&
            Number.isFinite(c.apkSizeBytes) &&
            c.apkSizeBytes >= 0
              ? c.apkSizeBytes
              : null,
          apkDownloadCount:
            typeof c.apkDownloadCount === 'number' &&
            Number.isFinite(c.apkDownloadCount) &&
            c.apkDownloadCount >= 0
              ? c.apkDownloadCount
              : null,
          deltaUrl:
            typeof c.deltaUrl === 'string' && c.deltaUrl.startsWith('https://')
              ? c.deltaUrl.slice(0, 500)
              : null,
          deltaName: c.deltaName ? sanitizeText(c.deltaName, 200) : null,
          deltaSizeBytes:
            typeof c.deltaSizeBytes === 'number' &&
            Number.isFinite(c.deltaSizeBytes) &&
            c.deltaSizeBytes >= 0
              ? c.deltaSizeBytes
              : null,
          webUrl:
            typeof c.webUrl === 'string' && c.webUrl.startsWith('https://')
              ? c.webUrl.slice(0, 500)
              : null,
          androidScheme: c.androidScheme
            ? sanitizeText(c.androidScheme, 80)
            : null,
          isNew: Boolean(c.isNew),
        };
      })
      .filter((item): item is AppContextSnapshot => item !== null);

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const latestSnapshot = await getLatestReleases({
      VISITS_KV: devKv,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? '',
    });
    const systemInstruction = buildSystemInstruction(
      sanitizedContext,
      latestSnapshot
    );

    try {
      const activeModels: string[] = [...MODEL_FALLBACK_CHAIN];
      const unavailableModels = new Set<string>();
      let lastError: unknown = null;
      let sawHighDemand = false;

      for (let round = 0; round <= RETRY_DELAYS_MS.length; round++) {
        if (round > 0) {
          const delayMs = RETRY_DELAYS_MS[round - 1];
          console.info(
            `[Gemini Chat] Waiting ${delayMs}ms before retry round ${round}/${RETRY_DELAYS_MS.length}...`
          );
          await sleep(delayMs);
        }

        let roundTriedAny = false;

        for (const model of activeModels) {
          if (unavailableModels.has(model)) {
            continue;
          }
          roundTriedAny = true;

          try {
            const reply = await generateChatReply(
              ai,
              model,
              systemInstruction,
              sanitizedMessages
            );
            console.info(
              `[Gemini Chat] Success with model "${model}" (round ${round}).`
            );
            await devKv.put(rateKey, String(quotaUsed + 1));
            if (sessionId) {
              await saveDevChatSession(sessionId, [
                ...sanitizedMessages,
                { role: 'assistant' as const, text: reply },
              ]);
            }
            res.json({
              reply,
              model,
              remaining: Math.max(0, DAILY_QUESTIONS_PER_VISITOR - quotaUsed - 1),
            });
            return;
          } catch (err) {
            lastError = err;
            const { status, message } = extractErrorDetails(err);

            if (isModelNotFoundError(err)) {
              unavailableModels.add(model);
              console.warn(
                `[Gemini Chat] Model "${model}" failed (404/not found, status=${status ?? 'n/a'}): ${message}`
              );
              continue;
            }

            if (isHighDemandError(err)) {
              sawHighDemand = true;
              console.warn(
                `[Gemini Chat] Model "${model}" failed due to 503/high demand (round ${round}, status=${status ?? 'n/a'}): ${message}`
              );
              continue;
            }

            console.error(
              `[Gemini Chat] Model "${model}" failed with non-retryable error (status=${status ?? 'n/a'}): ${message}`
            );
            throw err;
          }
        }

        if (!roundTriedAny || !sawHighDemand) {
          break;
        }
      }

      if (sawHighDemand) {
        res.status(503).json({
          error:
            'المساعد مشغول مؤقتاً بسبب الضغط المرتفع على خدمة Gemini حالياً. يمكنك إعادة المحاولة بعد قليل أو تصفح بطاقات التطبيقات مباشرة.',
        });
        return;
      }

      console.error('[Gemini Chat] All models failed:', lastError);
      res.status(502).json({
        error:
          'المساعد غير متاح مؤقتاً لتعذّر الوصول إلى نماذج Gemini. يرجى إعادة المحاولة بعد قليل أو تصفح بطاقات التطبيقات.',
      });
    } catch (err) {
      const { status, message } = extractErrorDetails(err);
      console.error(
        `[Gemini Chat] Unhandled error (status=${status ?? 'n/a'}): ${message}`
      );
      if (isHighDemandError(err)) {
        res.status(503).json({
          error:
            'المساعد مشغول مؤقتاً بسبب الضغط المرتفع على خدمة Gemini حالياً. يمكنك إعادة المحاولة بعد قليل أو تصفح بطاقات التطبيقات مباشرة.',
        });
        return;
      }
      res.status(502).json({
        error: 'تعذّر الاتصال بمساعد Gemini حالياً. يرجى المحاولة مرة أخرى.',
      });
    }
  });

  // Cycle 8, (ح4) 328: mount the two cycle-7 Functions endpoints the
  // dev server used to lack (see the imports above). Registered BEFORE
  // the Vite middleware / static SPA fallback below, so /api/* never
  // falls through to index.html. GITHUB_TOKEN comes from the environment
  // when set, exactly like production's secret.
  // Cycle 10, O4/R13: /api/latest joins them — it used to answer with
  // the SPA page locally (mounted only in production), so the footer
  // feed link and the «ما الجديد» data could only be tried live after
  // publish. Item 451: GET /api/chat (quota status, no consumption)
  // is mounted too — the chatbot reads its remaining count from it
  // when the window opens.
  app.get('/api/latest', async (req, res) => {
    const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const response = await latestOnRequestGet({
      request: new Request(url),
      env: {
        VISITS_KV: devKv,
        GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? '',
      },
    });
    await sendFunctionResponse(res, response);
  });

  app.get('/api/chat', async (req, res) => {
    const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const quotaHeaders: Record<string, string> = {};
    for (const name of ['cf-connecting-ip', 'x-forwarded-for']) {
      const value = req.get(name);
      if (value) quotaHeaders[name] = value;
    }
    if (!quotaHeaders['cf-connecting-ip'] && !quotaHeaders['x-forwarded-for']) {
      quotaHeaders['x-forwarded-for'] = req.ip || '127.0.0.1';
    }
    const response = await chatQuotaOnRequestGet({
      request: new Request(url, { headers: quotaHeaders }),
      env: {
        VISITS_KV: devKv,
        GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? '',
      },
    });
    await sendFunctionResponse(res, response);
  });

  app.get('/api/releases', async (req, res) => {
    const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const response = await releasesOnRequestGet({
      request: new Request(url),
      env: {
        VISITS_KV: devKv,
        GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? '',
      },
    });
    await sendFunctionResponse(res, response);
  });

  app.get('/api/readmes', async (req, res) => {
    const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const response = await readmesOnRequestGet({
      request: new Request(url),
      env: {
        VISITS_KV: devKv,
        GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? '',
      },
    });
    await sendFunctionResponse(res, response);
  });

  app.post('/api/chat-session', async (req, res) => {
    const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const response = await chatSessionOnRequestPost({
      request: new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body ?? {}),
      }),
      env: { VISITS_KV: devKv },
    });
    await sendFunctionResponse(res, response);
  });

  // SECFIX-1 FIX-1: dev parity for POST /api/room-attempt (same in-memory
  // KV as the other endpoints). The client IP travels as
  // cf-connecting-ip, exactly like production.
  app.post('/api/room-attempt', async (req, res) => {
    const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const response = await roomAttemptOnRequestPost({
      request: new Request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': req.ip || '127.0.0.1',
        },
        body: JSON.stringify(req.body ?? {}),
      }),
      env: { VISITS_KV: devKv },
    });
    await sendFunctionResponse(res, response);
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
