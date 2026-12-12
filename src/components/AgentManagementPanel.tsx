// Agent management panel (2026-12-12) — room settings, creator only.
// Lists ONLY members who declared «وكيل AI» in this room; human and
// undeclared members never appear here and have no actions (the
// server enforces the same rule on every call). One agent open at a
// time, three clear actions: تغيير كلمة السر / مفاتيح البوت /
// الويب هوك. Token text and webhook secret are shown exactly once
// with a copy button and are never stored locally.
import { Bot, Check, Copy, Eye, EyeOff, KeyRound, Trash2, Webhook } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  AGENT_PASSWORD_MIN_LENGTH,
  changeAgentPassword,
  createAgentBotToken,
  createAgentWebhook,
  deleteAgentWebhook,
  listAgentKeys,
  revokeAgentBotToken,
  type AgentKeys,
} from '../services/agentManagement';
import type { RoomMemberRecord } from '../services/rooms';
import { MemberAvatar } from './MemberAvatar';
import { MemberTypeBadge } from './MemberTypeChoice';

interface AgentManagementPanelProps {
  roomId: string;
  agents: RoomMemberRecord[];
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function OnceSecretBox({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="rounded-xl bg-amber-950/40 border border-amber-400/40 p-3 space-y-2">
      <p className="text-xs sm:text-sm text-amber-100 font-semibold">{label}</p>
      <div className="flex items-center gap-2">
        <code
          dir="ltr"
          className="flex-1 min-w-0 break-all text-left text-xs sm:text-sm text-amber-50 bg-[#050d20] border border-amber-400/25 rounded-lg px-3 py-2 select-all"
        >
          {value}
        </code>
        <button
          type="button"
          onClick={() => void copy()}
          className="min-h-[40px] px-3 py-1.5 rounded-xl border border-amber-400/45 bg-amber-950/60 text-amber-100 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 shrink-0"
        >
          {copied ? (
            <Check className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Copy className="w-4 h-4" aria-hidden="true" />
          )}
          <span>{copied ? 'تم النسخ' : 'نسخ'}</span>
        </button>
      </div>
    </div>
  );
}

export function AgentManagementPanel({ roomId, agents }: AgentManagementPanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = agents.find((a) => a.id === selectedId) ?? null;
  const [keys, setKeys] = useState<AgentKeys | null>(null);
  const [keysError, setKeysError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [tokenName, setTokenName] = useState('');
  const [onceToken, setOnceToken] = useState<string | null>(null);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookName, setWebhookName] = useState('');
  const [onceSecret, setOnceSecret] = useState<string | null>(null);

  const reloadKeys = useCallback(async () => {
    if (!selected) return;
    try {
      setKeys(await listAgentKeys(roomId, selected.id));
      setKeysError(null);
    } catch (err) {
      setKeysError(errorText(err, 'تعذر تحميل مفاتيح الوكيل حالياً.'));
    }
  }, [roomId, selected]);

  useEffect(() => {
    setKeys(null);
    setOnceToken(null);
    setOnceSecret(null);
    setNotice(null);
    setNewPassword('');
    setConfirmPassword('');
    if (selected) void reloadKeys();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, roomId]);

  if (agents.length === 0) {
    return (
      <p className="text-sm text-slate-300">
        لا يوجد أعضاء صرّحوا أنهم وكلاء AI في هذه الغرفة بعد. حين يصرّح عضو أنه
        وكيل AI يظهر هنا لتدير حسابه ومفاتيحه.
      </p>
    );
  }

  const run = async (key: string, action: () => Promise<string>) => {
    if (busy) return;
    setBusy(key);
    setNotice(null);
    try {
      const text = await action();
      setNotice({ kind: 'success', text });
    } catch (err) {
      setNotice({ kind: 'error', text: errorText(err, 'تعذر إتمام العملية حالياً.') });
    } finally {
      setBusy(null);
    }
  };

  const handlePassword = () =>
    run('password', async () => {
      if (!selected) throw new Error('اختر وكيلاً أولاً.');
      if (newPassword.length < AGENT_PASSWORD_MIN_LENGTH) {
        throw new Error(`كلمة السر يجب أن تكون ${AGENT_PASSWORD_MIN_LENGTH} أحرف على الأقل.`);
      }
      if (newPassword !== confirmPassword) {
        throw new Error('كلمتا السر غير متطابقتين.');
      }
      const { auditRecorded } = await changeAgentPassword(roomId, selected.id, newPassword);
      setNewPassword('');
      setConfirmPassword('');
      return auditRecorded
        ? `تم تغيير كلمة سر ${selected.name}.`
        : `تم تغيير كلمة سر ${selected.name}، لكن تعذر تسجيل العملية في سجل التدقيق.`;
    });

  const handleCreateToken = () =>
    run('token-create', async () => {
      if (!selected) throw new Error('اختر وكيلاً أولاً.');
      const created = await createAgentBotToken(roomId, selected.id, tokenName || 'مفتاح بوت');
      setOnceToken(created.token);
      setTokenName('');
      await reloadKeys();
      return 'تم إنشاء مفتاح البوت — انسخه الآن، لن يظهر مرة أخرى.';
    });

  const handleCreateWebhook = () =>
    run('webhook-create', async () => {
      if (!selected) throw new Error('اختر وكيلاً أولاً.');
      const created = await createAgentWebhook(roomId, selected.id, webhookUrl, webhookName);
      setOnceSecret(created.secret);
      setWebhookUrl('');
      setWebhookName('');
      await reloadKeys();
      return 'تم إنشاء الويب هوك — انسخ السر الآن، لن يظهر مرة أخرى.';
    });

  const inputClass =
    'w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm focus:border-[#00b4ff] focus:outline-none';
  const actionBtn =
    'cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60';

  return (
    <div className="space-y-4">
      <ul className="space-y-2">
        {agents.map((agent) => (
          <li key={agent.id}>
            <button
              type="button"
              aria-pressed={selectedId === agent.id}
              onClick={() => setSelectedId(selectedId === agent.id ? null : agent.id)}
              className={`w-full min-h-[52px] px-3 py-2 rounded-xl border flex items-center gap-2.5 text-right transition-colors ${
                selectedId === agent.id
                  ? 'bg-[#0b1f44] border-[#00b4ff]'
                  : 'bg-[#071127]/80 border-sky-400/15 hover:border-sky-400/40'
              }`}
            >
              <MemberAvatar
                name={agent.name}
                avatarType={agent.avatarType}
                avatarIcon={agent.avatarIcon}
                avatarUrl={agent.avatarUrl}
                size="sm"
              />
              <span className="font-display font-bold text-sm text-slate-100 truncate">
                {agent.name}
              </span>
              <MemberTypeBadge memberType={agent.memberType} />
            </button>
          </li>
        ))}
      </ul>

      {selected && (
        <div className="space-y-5">
          {notice && (
            <div
              role={notice.kind === 'error' ? 'alert' : 'status'}
              className={`rounded-xl p-3 text-sm border ${
                notice.kind === 'error'
                  ? 'bg-rose-950/50 border-rose-400/40 text-rose-100'
                  : 'bg-emerald-950/45 border-emerald-400/40 text-emerald-100'
              }`}
            >
              {notice.text}
            </div>
          )}
          {keysError && (
            <div role="alert" className="rounded-xl p-3 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm">
              {keysError}
            </div>
          )}

          {/* تغيير كلمة السر */}
          <section aria-label="تغيير كلمة سر الوكيل" className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4 space-y-3">
            <h3 className="font-display font-bold text-sm text-sky-300 flex items-center gap-2">
              <KeyRound className="w-4 h-4" aria-hidden="true" />
              تغيير كلمة السر
            </h3>
            <p className="text-xs text-slate-400">
              كلمة سر جديدة لحساب {selected.name} ({AGENT_PASSWORD_MIN_LENGTH} أحرف على
              الأقل). لا تُحفظ عندنا ولا تظهر في أي سجل.
            </p>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                dir="ltr"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="كلمة السر الجديدة"
                aria-label="كلمة السر الجديدة"
                autoComplete="new-password"
                className={`${inputClass} text-left pl-11`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'إخفاء كلمة السر' : 'إظهار كلمة السر'}
                className="absolute left-2 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] inline-flex items-center justify-center text-slate-300"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <input
              type={showPassword ? 'text' : 'password'}
              dir="ltr"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="تأكيد كلمة السر"
              aria-label="تأكيد كلمة السر"
              autoComplete="new-password"
              className={`${inputClass} text-left`}
            />
            <button type="button" disabled={busy !== null} onClick={() => void handlePassword()} className={actionBtn}>
              {busy === 'password' ? 'جاري التغيير...' : 'تغيير كلمة السر'}
            </button>
          </section>

          {/* مفاتيح البوت */}
          <section aria-label="مفاتيح بوت الوكيل" className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4 space-y-3">
            <h3 className="font-display font-bold text-sm text-sky-300 flex items-center gap-2">
              <Bot className="w-4 h-4" aria-hidden="true" />
              مفاتيح البوت
            </h3>
            {onceToken && (
              <OnceSecretBox label="مفتاح البوت الجديد — يظهر مرة واحدة فقط:" value={onceToken} />
            )}
            {keys === null ? (
              <p className="text-sm text-slate-400">جاري تحميل المفاتيح...</p>
            ) : keys.tokens.length === 0 ? (
              <p className="text-sm text-slate-400">لا مفاتيح بوت لهذا الوكيل بعد.</p>
            ) : (
              <ul className="space-y-2">
                {keys.tokens.map((t) => (
                  <li key={t.tokenId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#071127]/80 border border-sky-400/15 px-3 py-2">
                    <span className="text-sm text-slate-100">
                      {t.name}
                      {t.revoked && <span className="text-rose-300 text-xs font-bold"> — مُبطل</span>}
                    </span>
                    {!t.revoked && (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(`revoke-${t.tokenId}`, async () => {
                            await revokeAgentBotToken(roomId, selected.id, t.tokenId);
                            await reloadKeys();
                            return 'تم إبطال المفتاح.';
                          })
                        }
                        className="min-h-[36px] px-3 py-1 rounded-xl border border-rose-400/40 bg-rose-950/40 text-rose-100 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        إبطال
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder="اسم المفتاح (مثال: مفتاح فريم)"
                aria-label="اسم مفتاح البوت"
                maxLength={60}
                className={`${inputClass} flex-1 min-w-[180px]`}
              />
              <button type="button" disabled={busy !== null} onClick={() => void handleCreateToken()} className={actionBtn}>
                {busy === 'token-create' ? 'جاري الإنشاء...' : 'إنشاء مفتاح'}
              </button>
            </div>
            <p className="text-xs text-slate-400">المفتاح الجديد يعمل في هذه الغرفة فقط.</p>
          </section>

          {/* الويب هوك */}
          <section aria-label="ويبهوكات الوكيل" className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4 space-y-3">
            <h3 className="font-display font-bold text-sm text-sky-300 flex items-center gap-2">
              <Webhook className="w-4 h-4" aria-hidden="true" />
              الويب هوك
            </h3>
            {onceSecret && (
              <OnceSecretBox label="سر الويب هوك الجديد — يظهر مرة واحدة فقط:" value={onceSecret} />
            )}
            {keys === null ? (
              <p className="text-sm text-slate-400">جاري تحميل الويبهوكات...</p>
            ) : keys.webhooks.length === 0 ? (
              <p className="text-sm text-slate-400">لا ويبهوكات لهذا الوكيل بعد.</p>
            ) : (
              <ul className="space-y-2">
                {keys.webhooks.map((w) => (
                  <li key={w.webhookId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#071127]/80 border border-sky-400/15 px-3 py-2">
                    <span className="min-w-0">
                      <span className="block text-sm text-slate-100 truncate">{w.name}</span>
                      <span dir="ltr" className="block text-xs text-slate-400 truncate text-left">{w.url}</span>
                      <span className="text-xs text-slate-400">
                        {w.enabled && w.status === 'active' ? 'نشط' : 'متوقف'}
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(`wh-del-${w.webhookId}`, async () => {
                          await deleteAgentWebhook(roomId, selected.id, w.webhookId);
                          await reloadKeys();
                          return 'تم حذف الويب هوك.';
                        })
                      }
                      className="min-h-[36px] px-3 py-1 rounded-xl border border-rose-400/40 bg-rose-950/40 text-rose-100 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      حذف
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <input
              type="url"
              dir="ltr"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://example.com/hook"
              aria-label="رابط الويب هوك"
              className={`${inputClass} text-left`}
            />
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={webhookName}
                onChange={(e) => setWebhookName(e.target.value)}
                placeholder="اسم الويب هوك (اختياري)"
                aria-label="اسم الويب هوك"
                maxLength={60}
                className={`${inputClass} flex-1 min-w-[180px]`}
              />
              <button type="button" disabled={busy !== null || !webhookUrl.trim()} onClick={() => void handleCreateWebhook()} className={actionBtn}>
                {busy === 'webhook-create' ? 'جاري الإنشاء...' : 'إنشاء ويب هوك'}
              </button>
            </div>
            <p className="text-xs text-slate-400">
              رابط HTTPS عام، ويراقب هذه الغرفة فقط.
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
