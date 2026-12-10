// SPEC-DEVTOKENS-1.0.0 §5 — «مفاتيح الوكلاء للمستخدمين»: the developer
// picks an account (client-side search over the already-loaded accounts
// list), picks that account's rooms, and creates a bot token FOR that
// account. The full token text is shown exactly once, right after
// creation, with a copy button — after that it never appears again
// anywhere (closing the panel clears it from state; it is never stored
// in localStorage or Firestore). The list below comes from the server
// (GET /api/dev/bot-tokens) because the rules let only the owner read
// users/{uid}/botTokens directly. Follows BotTokensPanel's shape, but
// is a separate component: the owner panel's assumptions (caller ==
// owner, client-side list) are all wrong here.
import { useEffect, useMemo, useState } from 'react';
import { Copy, KeyRound, Plus, Search, ShieldAlert, Trash2, X } from 'lucide-react';
import type { DeveloperUserSummary } from '../services/developer';
import {
  createDevBotToken,
  listDevBotTokens,
  revokeDevBotToken,
  type DevBotTokenSummary,
} from '../services/devBotTokens';
import { MAX_ACTIVE_BOT_TOKENS } from '../services/botTokens';

interface DevBotTokensPanelProps {
  accounts: DeveloperUserSummary[];
  createToken?: typeof createDevBotToken;
  listTokens?: typeof listDevBotTokens;
  revokeToken?: typeof revokeDevBotToken;
}

export function DevBotTokensPanel({
  accounts,
  createToken = createDevBotToken,
  listTokens = listDevBotTokens,
  revokeToken = revokeDevBotToken,
}: DevBotTokensPanelProps) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<DeveloperUserSummary | null>(null);
  const [tokens, setTokens] = useState<DevBotTokenSummary[]>([]);
  const [isLoadingTokens, setIsLoadingTokens] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [selectedRooms, setSelectedRooms] = useState<string[]>([]);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const filteredAccounts = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return accounts;
    return accounts.filter(
      (a) =>
        a.username.toLowerCase().includes(needle) ||
        a.usernameLower.includes(needle) ||
        a.displayName.toLowerCase().includes(needle)
    );
  }, [accounts, search]);

  const memberRooms = useMemo(
    () =>
      (selected?.rooms ?? []).filter(
        (r) => r.role === 'creator' || r.role === 'member'
      ),
    [selected]
  );

  const roomNameOf = (roomId: string): string => {
    const link = (selected?.rooms ?? []).find((r) => r.roomId === roomId);
    return link?.roomName || roomId;
  };

  const refreshTokens = async (account: DeveloperUserSummary) => {
    const list = await listTokens(account.username);
    setTokens(list.tokens);
  };

  const handleSelect = async (account: DeveloperUserSummary) => {
    setSelected(account);
    setName('');
    setSelectedRooms([]);
    setCreatedToken(null);
    setCopied(false);
    setErrorMsg(null);
    setNotice(null);
    setConfirmRevokeId(null);
    setIsLoadingTokens(true);
    try {
      await refreshTokens(account);
    } catch (err) {
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر إتمام العملية حالياً. حاول لاحقاً.'
      );
    } finally {
      setIsLoadingTokens(false);
    }
  };

  useEffect(() => {
    // If the selected account disappears from the loaded list, clear it.
    if (selected && !accounts.some((a) => a.uid === selected.uid)) {
      setSelected(null);
      setTokens([]);
    }
  }, [accounts, selected]);

  const toggleRoom = (roomId: string) => {
    setSelectedRooms((prev) =>
      prev.includes(roomId)
        ? prev.filter((id) => id !== roomId)
        : [...prev, roomId]
    );
  };

  const handleCreate = async () => {
    if (!selected || isCreating) return;
    if (!name.trim()) {
      setErrorMsg('اكتب اسماً للمفتاح أولاً.');
      return;
    }
    setIsCreating(true);
    setErrorMsg(null);
    setNotice(null);
    setCreatedToken(null);
    try {
      const created = await createToken(selected.username, name.trim(), selectedRooms);
      setCreatedToken(created.token);
      setName('');
      setSelectedRooms([]);
      await refreshTokens(selected);
      setNotice('أُنشئ المفتاح. انسخه الآن — لن يظهر مرة أخرى.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر إتمام العملية حالياً. حاول لاحقاً.'
      );
    } finally {
      setIsCreating(false);
    }
  };

  const handleRevoke = async (tokenId: string) => {
    if (!selected) return;
    if (confirmRevokeId !== tokenId) {
      setConfirmRevokeId(tokenId);
      return;
    }
    setConfirmRevokeId(null);
    setRevokingId(tokenId);
    setErrorMsg(null);
    try {
      await revokeToken(selected.username, tokenId);
      await refreshTokens(selected);
      setNotice('أُبطل المفتاح فوراً ولم يعد يقرأ شيئاً.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر إتمام العملية حالياً. حاول لاحقاً.'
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
      setErrorMsg('تعذر النسخ التلقائي — انسخ المفتاح يدوياً من الحقل.');
    }
  };

  const activeCount = tokens.filter((t) => !t.revoked).length;
  const atCap = activeCount >= MAX_ACTIVE_BOT_TOKENS;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="font-display text-base font-bold text-white flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
          <span>مفاتيح الوكلاء للمستخدمين</span>
        </h3>
        <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
          أنشئ مفتاح وكيل لأي حساب، ليتصرف الوكيل باسم صاحبه في غرفه.
        </p>
      </div>

      {createdToken && (
        <div
          role="status"
          className="rounded-xl p-4 bg-amber-950/40 border border-amber-400/50 space-y-2"
        >
          <p className="text-sm font-bold text-amber-200 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4" aria-hidden="true" />
            <span>انسخ المفتاح الآن — لن يظهر مرة أخرى أبداً</span>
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
              <span>{copied ? 'تم النسخ' : 'نسخ'}</span>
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

      <div className="space-y-1.5">
        <label
          htmlFor="dev-bot-token-user-search"
          className="block text-sm font-semibold text-slate-100"
        >
          اختر الحساب
        </label>
        <div className="relative">
          <Search
            className="w-4 h-4 text-sky-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            id="dev-bot-token-user-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث بالاسم أو المعرّف…"
            className="w-full min-h-[44px] pr-10 pl-9 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm focus:border-[#00b4ff] focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="مسح البحث"
              className="absolute left-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>
        {search.trim() && filteredAccounts.length === 0 ? (
          <p className="text-sm text-slate-400 py-2">لا يوجد حساب بهذا الاسم.</p>
        ) : (
          search.trim() !== '' && (
            <ul className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 divide-y divide-sky-400/10 max-h-56 overflow-y-auto">
              {filteredAccounts.map((account) => (
                <li key={account.uid}>
                  <button
                    type="button"
                    onClick={() => void handleSelect(account)}
                    className="w-full text-right px-3.5 py-2.5 hover:bg-[#0b1f44] transition-colors"
                  >
                    <span className="block font-bold text-sm text-white truncate">
                      {account.displayName || account.username}
                    </span>
                    <span className="block text-xs text-slate-400" dir="ltr">
                      @{account.username}
                      {account.status === 'suspended' ? ' · موقوف' : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )
        )}
      </div>

      {selected && (
        <div className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="min-w-0">
            <p className="font-bold text-sm text-white truncate">
              {selected.displayName || selected.username}
            </p>
            <p className="text-xs text-slate-400" dir="ltr">
              @{selected.username}
            </p>
          </div>
          <span
            className={`text-xs font-semibold shrink-0 ${
              selected.status === 'suspended' ? 'text-amber-300' : 'text-emerald-300'
            }`}
          >
            {selected.status === 'suspended' ? 'موقوف' : 'نشط'}
          </span>
        </div>
      )}

      {selected && (
        <>
          {isLoadingTokens ? (
            <p className="text-sm text-slate-400 py-2">جاري تحميل مفاتيح الحساب...</p>
          ) : tokens.length === 0 ? (
            <p className="text-sm text-slate-400 py-2">
              لا توجد مفاتيح لهذا الحساب بعد.
            </p>
          ) : (
            <ul className="space-y-2">
              {tokens.map((token) => (
                <li
                  key={token.tokenId}
                  className={`rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
                    token.revoked ? 'opacity-60' : ''
                  }`}
                >
                  <div className="space-y-1 min-w-0">
                    <p className="font-bold text-sm text-white truncate">
                      {token.name}
                      {token.createdVia === 'developer' && (
                        <span className="mr-2 inline-block rounded-lg border border-sky-400/40 bg-sky-950/60 px-2 py-0.5 text-[11px] font-semibold text-sky-200">
                          أنشأه المطوّر
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-slate-400">
                      {token.revoked
                        ? 'مُبطل — لا يقرأ شيئاً'
                        : token.rooms.length === 0
                          ? 'بلا غرف — لا يقرأ شيئاً'
                          : token.rooms.map(roomNameOf).join('، ')}
                      {token.createdAt
                        ? ` · أُنشئ ${token.createdAt.toLocaleDateString('ar')}`
                        : ''}
                      {token.lastUsedAt
                        ? ` · آخر استعمال ${token.lastUsedAt.toLocaleDateString('ar')}`
                        : ''}
                    </p>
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
                            ? 'اضغط مرة أخرى للإبطال'
                            : 'إبطال'}
                      </span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4 space-y-3">
            <h4 className="font-bold text-sm text-sky-300">إنشاء مفتاح جديد</h4>
            {atCap ? (
              <p className="text-sm text-amber-300">
                وصل هذا الحساب إلى الحد الأقصى (5 مفاتيح). أبطل مفتاحاً قديماً
                أولاً.
              </p>
            ) : memberRooms.length === 0 ? (
              <p className="text-sm text-slate-400">
                هذا الحساب ليس عضواً في أي غرفة بعد.
              </p>
            ) : (
              <>
                <div className="space-y-1.5">
                  <label
                    htmlFor="dev-bot-token-name"
                    className="block text-sm font-semibold text-slate-100"
                  >
                    اسم المفتاح
                  </label>
                  <input
                    id="dev-bot-token-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={60}
                    placeholder="اسم المفتاح (مثال: رمز فريم للقراءة)"
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm focus:border-[#00b4ff] focus:outline-none"
                  />
                </div>
                <fieldset className="space-y-2">
                  <legend className="text-sm font-semibold text-slate-100">
                    الغرف التي هو عضو فيها
                  </legend>
                  <div className="flex flex-wrap gap-2">
                    {memberRooms.map((room) => {
                      const isSelected = selectedRooms.includes(room.roomId);
                      return (
                        <button
                          key={room.roomId}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => toggleRoom(room.roomId)}
                          className={`min-h-[40px] px-3.5 py-1.5 rounded-xl border text-sm font-semibold transition-colors ${
                            isSelected
                              ? 'bg-[#0b1f44] border-[#00b4ff] text-white'
                              : 'bg-[#050d20] border-sky-400/25 text-slate-300 hover:border-sky-400/50 hover:text-white'
                          }`}
                        >
                          {room.roomName || room.roomId}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
                <button
                  type="button"
                  onClick={() => void handleCreate()}
                  disabled={isCreating}
                  className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-display font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>{isCreating ? 'جاري الإنشاء...' : 'إنشاء المفتاح'}</span>
                </button>
              </>
            )}
          </div>
        </>
      )}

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
