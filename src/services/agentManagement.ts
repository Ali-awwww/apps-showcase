// Agent management client (2026-12-12): the room creator manages an
// AI-declared member's account from room settings. Every call is
// guarded server-side (creator + target declared 'ai' in this room);
// this service only shapes requests. Secrets (new password, token
// text, webhook secret) travel once and are never stored locally.
import { apiFetch, isoToDateOrNull, type ApiFetchDeps } from './apiClient';

export const AGENT_PASSWORD_MIN_LENGTH = 8;
export const AGENT_PASSWORD_MAX_LENGTH = 128;

export interface AgentBotTokenSummary {
  tokenId: string;
  name: string;
  rooms: string[];
  createdAt: Date | null;
  lastUsedAt: Date | null;
  revoked: boolean;
}

export interface AgentWebhookSummary {
  webhookId: string;
  url: string;
  rooms: string[];
  name: string;
  enabled: boolean;
  status: string;
  createdAt: Date | null;
}

export interface AgentKeys {
  tokens: AgentBotTokenSummary[];
  webhooks: AgentWebhookSummary[];
}

function agentPath(roomId: string, memberId: string, action: string): string {
  return `/api/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(memberId)}/agent/${action}`;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((r): r is string => typeof r === 'string')
    : [];
}

export async function listAgentKeys(
  roomId: string,
  memberId: string,
  deps?: ApiFetchDeps
): Promise<AgentKeys> {
  const payload = await apiFetch(agentPath(roomId, memberId, 'keys'), {
    method: 'GET',
    defaultError: 'تعذر تحميل مفاتيح الوكيل حالياً.',
    ...deps,
  });
  const tokens = (Array.isArray(payload.tokens) ? payload.tokens : []).map(
    (t: Record<string, unknown>) => ({
      tokenId: typeof t.tokenId === 'string' ? t.tokenId : '',
      name: typeof t.name === 'string' ? t.name : 'رمز',
      rooms: asStringArray(t.rooms),
      createdAt: isoToDateOrNull(t.createdAt),
      lastUsedAt: isoToDateOrNull(t.lastUsedAt),
      revoked: t.revoked === true,
    })
  );
  const webhooks = (Array.isArray(payload.webhooks) ? payload.webhooks : []).map(
    (w: Record<string, unknown>) => ({
      webhookId: typeof w.webhookId === 'string' ? w.webhookId : '',
      url: typeof w.url === 'string' ? w.url : '',
      rooms: asStringArray(w.rooms),
      name: typeof w.name === 'string' ? w.name : 'ويبهوك',
      enabled: w.enabled !== false,
      status: typeof w.status === 'string' ? w.status : 'active',
      createdAt: isoToDateOrNull(w.createdAt),
    })
  );
  return { tokens, webhooks };
}

export async function changeAgentPassword(
  roomId: string,
  memberId: string,
  newPassword: string,
  deps?: ApiFetchDeps
): Promise<{ auditRecorded: boolean }> {
  if (
    newPassword.length < AGENT_PASSWORD_MIN_LENGTH ||
    newPassword.length > AGENT_PASSWORD_MAX_LENGTH
  ) {
    throw new Error(
      `كلمة السر يجب أن تكون بين ${AGENT_PASSWORD_MIN_LENGTH} و${AGENT_PASSWORD_MAX_LENGTH} حرفاً.`
    );
  }
  const payload = await apiFetch(agentPath(roomId, memberId, 'password'), {
    method: 'POST',
    body: { newPassword },
    defaultError: 'تعذر تغيير كلمة السر حالياً.',
    ...deps,
  });
  return { auditRecorded: payload.auditRecorded !== false };
}

export async function createAgentBotToken(
  roomId: string,
  memberId: string,
  name: string,
  deps?: ApiFetchDeps
): Promise<{ token: string; tokenId: string; auditRecorded: boolean }> {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 60) {
    throw new Error('اسم الرمز يجب أن يكون بين 1 و60 حرفاً.');
  }
  const payload = await apiFetch(agentPath(roomId, memberId, 'bot-tokens'), {
    method: 'POST',
    body: { name: trimmed, rooms: [roomId] },
    defaultError: 'تعذر إنشاء الرمز حالياً.',
    ...deps,
  });
  if (typeof payload.token !== 'string' || typeof payload.tokenId !== 'string') {
    throw new Error('تعذر إنشاء الرمز حالياً.');
  }
  return {
    token: payload.token,
    tokenId: payload.tokenId,
    auditRecorded: payload.auditRecorded !== false,
  };
}

export async function revokeAgentBotToken(
  roomId: string,
  memberId: string,
  tokenId: string,
  deps?: ApiFetchDeps
): Promise<void> {
  await apiFetch(agentPath(roomId, memberId, 'bot-tokens'), {
    method: 'DELETE',
    body: { tokenId },
    defaultError: 'تعذر إبطال الرمز حالياً.',
    ...deps,
  });
}

export async function createAgentWebhook(
  roomId: string,
  memberId: string,
  url: string,
  name: string,
  deps?: ApiFetchDeps
): Promise<{ webhookId: string; secret: string; auditRecorded: boolean }> {
  const payload = await apiFetch(agentPath(roomId, memberId, 'webhooks'), {
    method: 'POST',
    body: { url: url.trim(), name: name.trim() || 'ويبهوك', rooms: [roomId] },
    defaultError: 'تعذر إنشاء الويبهوك حالياً.',
    ...deps,
  });
  if (typeof payload.webhookId !== 'string' || typeof payload.secret !== 'string') {
    throw new Error('تعذر إنشاء الويبهوك حالياً.');
  }
  return {
    webhookId: payload.webhookId,
    secret: payload.secret,
    auditRecorded: payload.auditRecorded !== false,
  };
}

export async function deleteAgentWebhook(
  roomId: string,
  memberId: string,
  webhookId: string,
  deps?: ApiFetchDeps
): Promise<void> {
  await apiFetch(agentPath(roomId, memberId, 'webhooks'), {
    method: 'DELETE',
    body: { webhookId },
    defaultError: 'تعذر حذف الويبهوك حالياً.',
    ...deps,
  });
}

// Human/AI separation: creator creates an agent account; secrets
// returned once, never stored.
export interface CreatedAgent {
  memberId: string;
  username: string;
  displayName: string;
  password: string;
  token: string;
}

export async function createAgentAccount(
  roomId: string,
  username: string,
  displayName: string,
  deps?: ApiFetchDeps
): Promise<CreatedAgent> {
  const payload = await apiFetch(
    `/api/rooms/${encodeURIComponent(roomId)}/agents`,
    {
      method: 'POST',
      body: { username, displayName },
      defaultError: 'تعذر إنشاء حساب الوكيل حالياً.',
      ...deps,
    }
  );
  return {
    memberId: String(payload.memberId ?? ''),
    username: String(payload.username ?? username),
    displayName: String(payload.displayName ?? displayName),
    password: String(payload.password ?? ''),
    token: String(payload.token ?? ''),
  };
}
