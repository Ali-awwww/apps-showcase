// SPEC-CHATAPI-1.0.0 §9 F1 — «للوكلاء»: the owner's static read tokens.
// The full token text is shown exactly once, right after creation, with
// a copy button — after that it never appears again anywhere (a lost
// token means revoke + create a new one). Max 5 active tokens (Q2).
import { useEffect, useState } from 'react';
import { Copy, KeyRound, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import type { UserRoomRecord } from '../services/auth';
import {
  countActiveBotTokens,
  createBotToken,
  listBotTokens,
  MAX_ACTIVE_BOT_TOKENS,
  revokeBotToken,
  type BotTokenSummary,
} from '../services/botTokens';

interface BotTokensPanelProps {
  uid: string;
  userRooms: UserRoomRecord[];
  initialTokens?: BotTokenSummary[];
  createToken?: typeof createBotToken;
  revokeToken?: typeof revokeBotToken;
  listTokens?: typeof listBotTokens;
}

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

export function BotTokensPanel({
  uid,
  userRooms,
  initialTokens,
  createToken = createBotToken,
  revokeToken = revokeBotToken,
  listTokens = listBotTokens,
}: BotTokensPanelProps) {
  const [tokens, setTokens] = useState<BotTokenSummary[]>(initialTokens ?? []);
  const [isLoading, setIsLoading] = useState(!initialTokens);
  const [isCreating, setIsCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [selectedRooms, setSelectedRooms] = useState<string[]>([]);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const memberRooms = userRooms.filter(
    (r) => r.role === 'creator' || r.role === 'member'
  );

  useEffect(() => {
    if (initialTokens) return;
    let cancelled = false;
    setIsLoading(true);
    listTokens(uid)
      .then((list) => {
        if (!cancelled) setTokens(list);
      })
      .catch(() => {
        if (!cancelled) setErrorMsg('تعذر تحميل رموزك حالياً.');
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [uid, initialTokens, listTokens]);

  const refresh = async () => {
    const list = await listTokens(uid);
    setTokens(list);
  };

  const toggleRoom = (roomId: string) => {
    setSelectedRooms((prev) =>
      prev.includes(roomId)
        ? prev.filter((id) => id !== roomId)
        : [...prev, roomId]
    );
  };

  const handleCreate = async () => {
    if (isCreating) return;
    if (!name.trim()) {
      setErrorMsg('اكتب اسماً للرمز أولاً (مثال: رمز فريم للقراءة).');
      return;
    }
    setIsCreating(true);
    setErrorMsg(null);
    setNotice(null);
    setCreatedToken(null);
    try {
      const created = await createToken(name.trim(), selectedRooms);
      setCreatedToken(created.token);
      setName('');
      setSelectedRooms([]);
      await refresh();
      setNotice('أُنشئ الرمز. انسخه الآن — لن يظهر مرة أخرى.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر إنشاء الرمز حالياً.'
      );
    } finally {
      setIsCreating(false);
    }
  };

  const handleRevoke = async (tokenId: string) => {
    if (confirmRevokeId !== tokenId) {
      setConfirmRevokeId(tokenId);
      return;
    }
    setConfirmRevokeId(null);
    setRevokingId(tokenId);
    setErrorMsg(null);
    try {
      await revokeToken(tokenId);
      await refresh();
      setNotice('أُبطل الرمز فوراً ولم يعد يقرأ شيئاً.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر إبطال الرمز حالياً.'
      );
    } finally {
      setRevokingId(null);
    }
  };

  const handleCopy = async () => {
    if (!createdToken) return;
    try {
      await navigator.clipboard.writeText(createdToken);
      setCopied(true);
    } catch {
      setErrorMsg('تعذر النسخ التلقائي — انسخ الرمز يدوياً من الحقل.');
    }
  };

  const activeCount = countActiveBotTokens(tokens);
  const atCap = activeCount >= MAX_ACTIVE_BOT_TOKENS;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="font-display text-base font-bold text-white flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
          <span>رموزي للقراءة</span>
        </h3>
        <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
          رمز ثابت يتيح لوكيل أو برنامج قراءة رسائل غرفك بصيغة JSON دون فتح
          المتصفح. الرمز للقراءة فقط، ولا ينشئ جلسة ولا يطرد أحداً. اختر
          الغرف صراحة — رمز بلا غرف لا يقرأ شيئاً.
        </p>
      </div>

      {createdToken && (
        <div
          role="status"
          className="rounded-xl p-4 bg-amber-950/40 border border-amber-400/50 space-y-2"
        >
          <p className="text-sm font-bold text-amber-200 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4" aria-hidden="true" />
            <span>انسخ الرمز الآن — لن يظهر مرة أخرى أبداً</span>
          </p>
          <p
            dir="ltr"
            className="px-3 py-2 rounded-lg bg-[#050d20] border border-amber-400/40 font-mono-tabular text-sm text-amber-100 text-left break-all select-all"
          >
            {createdToken}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="min-h-[40px] px-4 py-1.5 rounded-xl border border-amber-400/50 bg-amber-950/50 hover:border-amber-300 text-amber-100 text-sm font-semibold inline-flex items-center gap-2 transition-colors"
            >
              <Copy className="w-4 h-4" aria-hidden="true" />
              <span>{copied ? 'تم النسخ' : 'نسخ الرمز'}</span>
            </button>
            <button
              type="button"
              onClick={() => setCreatedToken(null)}
              className="min-h-[40px] px-4 py-1.5 rounded-xl border border-sky-400/30 bg-[#050d20] text-slate-300 hover:text-white text-sm font-medium transition-colors"
            >
              أخفيته وحفظته
            </button>
          </div>
        </div>
      )}

      {isLoading ? (
        <p className="text-sm text-slate-400 py-2">جاري تحميل رموزك...</p>
      ) : tokens.length === 0 ? (
        <p className="text-sm text-slate-400 py-2">
          لا توجد رموز بعد. أنشئ أول رمز من الأسفل.
        </p>
      ) : (
        <ul className="space-y-2">
          {tokens.map((token) => {
            const stale =
              !token.revoked &&
              token.lastUsedAt === null &&
              token.createdAt !== null &&
              Date.now() - token.createdAt.getTime() > NINETY_DAYS_MS;
            return (
              <li
                key={token.tokenId}
                className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <p className="font-bold text-sm text-white truncate">
                    {token.name}
                  </p>
                  <p className="text-xs text-slate-400">
                    {token.revoked
                      ? 'مُبطل — لا يقرأ شيئاً'
                      : token.rooms.length === 0
                        ? 'بلا غرف — لا يقرأ شيئاً'
                        : `${token.rooms.length} غرفة`}
                    {token.lastUsedAt
                      ? ` · آخر استعمال ${token.lastUsedAt.toLocaleDateString('ar')}`
                      : ''}
                  </p>
                  {stale && (
                    <p className="text-xs text-amber-300">
                      لم يُستخدم منذ 90 يوماً — يُقترح إبطاله.
                    </p>
                  )}
                </div>
                {!token.revoked && (
                  <button
                    type="button"
                    onClick={() => void handleRevoke(token.tokenId)}
                    disabled={revokingId === token.tokenId}
                    className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-rose-400/40 bg-rose-950/40 hover:bg-rose-900/60 text-rose-100 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {revokingId === token.tokenId
                        ? 'جاري الإبطال...'
                        : confirmRevokeId === token.tokenId
                          ? 'تأكيد الإبطال؟'
                          : 'إبطال'}
                    </span>
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4 space-y-3">
        <h4 className="font-bold text-sm text-sky-300">إنشاء رمز جديد</h4>
        {atCap ? (
          <p className="text-sm text-amber-300">
            وصلت إلى الحد الأقصى (5 رموز نشطة). أبطل رمزاً قديماً قبل إنشاء
            رمز جديد.
          </p>
        ) : (
          <>
            <div className="space-y-1.5">
              <label
                htmlFor="bot-token-name"
                className="block text-sm font-semibold text-slate-100"
              >
                اسم الرمز
              </label>
              <input
                id="bot-token-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={60}
                placeholder="مثال: رمز فريم للقراءة"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm focus:border-[#00b4ff] focus:outline-none"
              />
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-semibold text-slate-100">
                الغرف التي يقرأها الرمز (اختر صراحة)
              </legend>
              {memberRooms.length === 0 ? (
                <p className="text-xs text-slate-400">
                  لست عضواً في أي غرفة بعد — أنشئ غرفة أو انضم إلى واحدة أولاً.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {memberRooms.map((room) => {
                    const selected = selectedRooms.includes(room.roomId);
                    return (
                      <button
                        key={room.roomId}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => toggleRoom(room.roomId)}
                        className={`min-h-[40px] px-3.5 py-1.5 rounded-xl border text-sm font-semibold transition-colors ${
                          selected
                            ? 'bg-[#0b1f44] border-[#00b4ff] text-white'
                            : 'bg-[#050d20] border-sky-400/25 text-slate-300 hover:border-sky-400/50 hover:text-white'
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
              onClick={() => void handleCreate()}
              disabled={isCreating}
              className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-display font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>{isCreating ? 'جاري الإنشاء...' : 'إنشاء الرمز'}</span>
            </button>
          </>
        )}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl p-3 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
        >
          {errorMsg}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-xl p-3 bg-emerald-950/45 border border-emerald-400/40 text-emerald-100 text-sm"
        >
          {notice}
        </div>
      )}
    </div>
  );
}
