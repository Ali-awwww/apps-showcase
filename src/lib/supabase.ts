import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const ROOM_MEDIA_BUCKET = 'room-media';

// Public project URL — mirror of DEFAULT_SUPABASE_URL in
// functions/api/_lib/room-media.ts (server). Used only as the
// fallback storage origin for media-URL validation when the build
// carries no VITE_SUPABASE_URL; it is not a secret.
export const DEFAULT_SUPABASE_URL =
  'https://rfielbpyvgcpqqebmtgd.supabase.co';

// Storage base URL for media-URL validation (SPEC-MEDIAURL-1.0.0).
// Unlike getSupabaseConfig this does not require the anon key: the
// read guard must keep working when uploads are unconfigured.
export function getSupabaseStorageBaseUrl(): string {
  const url = readEnvValue('VITE_SUPABASE_URL') || DEFAULT_SUPABASE_URL;
  return url.replace(/\/+$/, '');
}

export interface SupabaseEnvConfig {
  url: string;
  anonKey: string;
}

function readEnvValue(key: 'VITE_SUPABASE_URL' | 'VITE_SUPABASE_ANON_KEY'): string {
  const metaEnv =
    typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, unknown> }).env
      ? (import.meta as unknown as { env: Record<string, unknown> }).env
      : undefined;
  const fromMeta = metaEnv?.[key];
  if (typeof fromMeta === 'string' && fromMeta.trim()) {
    return fromMeta.trim();
  }
  if (typeof process !== 'undefined' && process.env) {
    const fromProc = process.env[key];
    if (typeof fromProc === 'string' && fromProc.trim()) {
      return fromProc.trim();
    }
  }
  return '';
}

export function getSupabaseConfig(): SupabaseEnvConfig | null {
  const url = readEnvValue('VITE_SUPABASE_URL');
  const anonKey = readEnvValue('VITE_SUPABASE_ANON_KEY');
  if (!url || !anonKey) {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
  } catch {
    return null;
  }
  return { url: url.replace(/\/+$/, ''), anonKey };
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseConfig() !== null;
}

function createProgressAwareFetch(
  onProgress?: (percent: number) => void
): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const shouldTrackXhr =
      Boolean(onProgress) &&
      typeof XMLHttpRequest !== 'undefined' &&
      (method === 'POST' || method === 'PUT') &&
      init?.body !== undefined &&
      init?.body !== null;

    if (!shouldTrackXhr || !onProgress) {
      return fetch(input, init);
    }

    const requestUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    return new Promise<Response>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, requestUrl, true);
      xhr.responseType = 'arraybuffer';

      const headers = new Headers(init?.headers);
      headers.forEach((value, name) => {
        // Let the browser set multipart/form-data boundary automatically when body is FormData.
        if (
          typeof FormData !== 'undefined' &&
          init?.body instanceof FormData &&
          name.toLowerCase() === 'content-type'
        ) {
          return;
        }
        xhr.setRequestHeader(name, value);
      });

      if (init?.signal) {
        if (init.signal.aborted) {
          xhr.abort();
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        init.signal.addEventListener(
          'abort',
          () => {
            xhr.abort();
          },
          { once: true }
        );
      }

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          const pct = Math.min(100, Math.max(0, Math.round((evt.loaded / evt.total) * 100)));
          onProgress(pct);
        }
      };

      xhr.onload = () => {
        onProgress(100);
        const responseHeaders = new Headers();
        const rawHeaders = xhr.getAllResponseHeaders();
        for (const line of rawHeaders.trim().split(/[\r\n]+/)) {
          const colonIdx = line.indexOf(':');
          if (colonIdx > 0) {
            const key = line.slice(0, colonIdx).trim();
            const val = line.slice(colonIdx + 1).trim();
            responseHeaders.append(key, val);
          }
        }
        const body =
          xhr.status === 204 || xhr.status === 304 ? null : xhr.response;
        resolve(
          new Response(body, {
            status: xhr.status || 200,
            statusText: xhr.statusText || 'OK',
            headers: responseHeaders,
          })
        );
      };

      xhr.onerror = () => {
        reject(new Error('تعذر الاتصال بخدمة التخزين أثناء رفع الملف.'));
      };

      xhr.onabort = () => {
        reject(new DOMException('Aborted', 'AbortError'));
      };

      xhr.send(init?.body as XMLHttpRequestBodyInit);
    });
  };
}

let cachedClient: SupabaseClient | null = null;
let cachedConfigKey = '';

export function createSupabaseStorageClient(
  onUploadProgress?: (percent: number) => void,
  overrideConfig?: SupabaseEnvConfig
): SupabaseClient {
  const cfg = overrideConfig ?? getSupabaseConfig();
  if (!cfg) {
    throw new Error(
      'خدمة تخزين الوسائط (Supabase Storage) غير مهيأة حالياً. أضف VITE_SUPABASE_URL و VITE_SUPABASE_ANON_KEY إلى إعدادات البيئة وأنشئ حاوية room-media.'
    );
  }

  return createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    ...(onUploadProgress
      ? {
          global: {
            fetch: createProgressAwareFetch(onUploadProgress),
          },
        }
      : {}),
  });
}

export function getSupabaseClient(): SupabaseClient {
  const cfg = getSupabaseConfig();
  if (!cfg) {
    throw new Error(
      'خدمة تخزين الوسائط (Supabase Storage) غير مهيأة حالياً. أضف VITE_SUPABASE_URL و VITE_SUPABASE_ANON_KEY إلى إعدادات البيئة وأنشئ حاوية room-media.'
    );
  }
  const key = `${cfg.url}|${cfg.anonKey}`;
  if (!cachedClient || cachedConfigKey !== key) {
    cachedClient = createSupabaseStorageClient(undefined, cfg);
    cachedConfigKey = key;
  }
  return cachedClient;
}
