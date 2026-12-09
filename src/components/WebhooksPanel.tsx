// SPEC-CHATAPI-1.0.0 §9 F4 / Q5 — «الويبهوكات»: register a URL that
// receives every new message in chosen rooms (HMAC-signed), list the
// caller's webhooks, pause/resume, delete. The secret is shown ONCE
// at creation («لن يظهر مرة أخرى») and never stored locally.
import { useEffect, useState } from 'react';
import {
  deleteWebhook,
  listMyWebhooks,
  registerWebhook,
  validateWebhookRegistration,
  type WebhookRecord,
} from '../services/webhooks';

interface WebhooksPanelProps {
  uid: string;
  rooms: Array<{ roomId: string; roomName: string }>;
}

export function WebhooksPanel({ uid, rooms }: WebhooksPanelProps) {
  const [webhooks, setWebhooks] = useState<WebhookRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [selectedRooms, setSelectedRooms] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newSecret, setNewSecret] = useState<{
    webhookId: string;
    secret: string;
  } | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);

  const refresh = async () => {
    try {
      setWebhooks(await listMyWebhooks(uid));
    } catch {
      // A failed list leaves the panel empty rather than an error wall.
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid]);

  const toggleRoom = (roomId: string) => {
    setSelectedRooms((prev) =>
      prev.includes(roomId)
        ? prev.filter((r) => r !== roomId)
        : [...prev, roomId]
    );
  };

  const handleRegister = async () => {
    if (busy) return;
    const problem = validateWebhookRegistration(url, selectedRooms);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await registerWebhook(url, selectedRooms, name.trim());
      setNewSecret(created);
      setUrl('');
      setName('');
      setSelectedRooms([]);
      setNotice('تم تسجيل الويبهوك. انسخ السر الآن — لن يظهر مرة أخرى.');
      await refresh();
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر تسجيل الويبهوك حالياً.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (webhookId: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteWebhook(webhookId);
      setConfirmingDeleteId(null);
      setNotice('تم حذف الويبهوك.');
      await refresh();
    } catch (err) {
      setError(
        err instanceof Error && err.message ? err.message : 'تعذر حذف الويبهوك.'
      );
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="font-display font-bold text-base sm:text-lg text-sky-300">
          الويبهوكات
        </h3>
        <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
          سجّل رابطاً يستقبل كل رسالة جديدة في الغرف التي تختارها، موقّعة
          بختم HMAC للتأكد من مصدرها. كل رسالة تُرسل مرة واحدة فقط لكل
          رابط، ويتوقف الرابط تلقائياً بعد 5 محاولات فاشلة متتالية.
        </p>
      </div>

      {newSecret && (
        <div
          role="status"
          className="rounded-xl p-3.5 bg-emerald-950/50 border border-emerald-400/45 text-emerald-100 text-sm space-y-2"
        >
          <p className="font-bold">سر الويبهوك — انسخه الآن، لن يظهر مرة أخرى:</p>
          <p className="font-mono text-xs break-all select-all bg-black/40 rounded-lg p-2.5">
            {newSecret.secret}
          </p>
          <button
            type="button"
            onClick={() => void copyText(newSecret.secret)}
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-emerald-400/45 bg-emerald-900/50 hover:bg-emerald-800 text-white text-xs sm:text-sm font-bold transition-colors"
          >
            نسخ السر
          </button>
        </div>
      )}

      <div className="space-y-3 rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4">
        <label className="block space-y-1.5">
          <span className="text-xs sm:text-sm font-semibold text-slate-200">
            رابط الويبهوك (HTTPS عام فقط)
          </span>
          <input
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/hook"
            dir="ltr"
            className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-sky-400/25 bg-[#030a1c] text-white text-sm placeholder:text-slate-500 focus:outline-none focus:border-[#00b4ff]"
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs sm:text-sm font-semibold text-slate-200">
            اسم الويبهوك (اختياري)
          </span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="خادمي"
            className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-sky-400/25 bg-[#030a1c] text-white text-sm placeholder:text-slate-500 focus:outline-none focus:border-[#00b4ff]"
          />
        </label>
        <fieldset className="space-y-2">
          <legend className="text-xs sm:text-sm font-semibold text-slate-200">
            الغرف التي يراقبها هذا الويبهوك
          </legend>
          {rooms.length === 0 ? (
            <p className="text-xs sm:text-sm text-slate-400">
              لا غرف محفوظة بعد — أنشئ غرفة أو انضم إلى واحدة أولاً.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {rooms.map((room) => {
                const selected = selectedRooms.includes(room.roomId);
                return (
                  <button
                    key={room.roomId}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleRoom(room.roomId)}
                    className={`min-h-[38px] px-3 py-1.5 rounded-xl border text-xs sm:text-sm font-semibold transition-colors ${
                      selected
                        ? 'bg-[#0b1f44] border-[#00b4ff] text-white'
                        : 'bg-[#050d20] border-sky-400/25 text-slate-300 hover:border-sky-400/50'
                    }`}
                  >
                    {room.roomName || room.roomId}
                  </button>
                );
              })}
            </div>
          )}
        </fieldset>
        <button
          type="button"
          onClick={() => void handleRegister()}
          disabled={busy || rooms.length === 0}
          className="min-h-[42px] px-4 py-2 rounded-xl bg-[#00b4ff] hover:bg-sky-400 text-[#030712] font-display font-bold text-xs sm:text-sm transition-colors disabled:opacity-60"
        >
          {busy ? 'جاري التسجيل...' : 'تسجيل الويبهوك'}
        </button>
        {error && (
          <p role="alert" className="text-xs sm:text-sm text-rose-200">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="text-xs sm:text-sm text-emerald-200">
            {notice}
          </p>
        )}
      </div>

      <div className="space-y-2.5">
        <h4 className="text-xs sm:text-sm font-bold text-slate-200">
          ويبهوكاتي ({webhooks.length})
        </h4>
        {loading ? (
          <p className="text-xs sm:text-sm text-slate-400">جاري التحميل...</p>
        ) : webhooks.length === 0 ? (
          <p className="text-xs sm:text-sm text-slate-400">
            لا ويبهوكات مسجلة بعد.
          </p>
        ) : (
          webhooks.map((hook) => (
            <div
              key={hook.id}
              className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-3.5 space-y-2"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-sm text-white">{hook.name}</span>
                <span
                  className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                    hook.status === 'paused'
                      ? 'bg-amber-500/20 text-amber-200'
                      : 'bg-emerald-500/20 text-emerald-200'
                  }`}
                >
                  {hook.status === 'paused' ? 'متوقف تلقائياً' : 'نشط'}
                </span>
                {!hook.enabled && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-500/20 text-slate-300">
                    معطّل
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-300 break-all font-mono" dir="ltr">
                {hook.url}
              </p>
              <p className="text-xs text-slate-400">
                {hook.rooms.length} غرفة
                {hook.consecutiveFailures > 0 &&
                  ` • ${hook.consecutiveFailures} محاولة فاشلة متتالية`}
                {hook.status === 'paused' &&
                  ' • أُوقف بعد 5 محاولات فاشلة — احذفه وسجّل رابطاً جديداً'}
              </p>
              {confirmingDeleteId === hook.id ? (
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleDelete(hook.id)}
                    disabled={busy}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-rose-300/70 bg-rose-900/70 text-white text-xs sm:text-sm font-bold transition-colors disabled:opacity-60"
                  >
                    تأكيد الحذف
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingDeleteId(null)}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-sky-400/30 text-slate-200 text-xs sm:text-sm font-bold transition-colors"
                  >
                    إلغاء
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingDeleteId(hook.id)}
                  disabled={busy}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-rose-400/35 text-rose-200 text-xs sm:text-sm font-bold transition-colors disabled:opacity-60"
                >
                  حذف الويبهوك
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
