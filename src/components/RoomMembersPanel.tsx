import { UserCheck, UserMinus, Users, X } from 'lucide-react';
import type { RoomMemberPanelEntry } from '../lib/presence';
import { PRESET_AVATAR_ICONS } from '../lib/avatars';
import type { RoomMemberRecord } from '../services/rooms';
import { MemberAvatar, PresetAvatarGlyph } from './MemberAvatar';

interface RoomMembersPanelProps {
  // One unified list for every view (SPEC-SCR §3.6.3.2): the same
  // deduped, ordered set as the bottom «قائمة الأعضاء ورتبهم» — creator
  // first, then rank, then name. Presence is only a green dot on the
  // row, never a separate list.
  entries: RoomMemberPanelEntry[];
  onClose: () => void;
  // SPEC-ROOMUX R1.2: full-list mode — the same creator controls the old
  // bottom section had (rank <select>, «إخراج», «طلبات الدخول»). `members`
  // carries the member docs so the callbacks receive the record; the
  // rendered rows still come from `entries` (one row per distinct person).
  members?: RoomMemberRecord[];
  isCreator?: boolean;
  activeRanks?: string[];
  pendingRequestsCount?: number;
  memberBusyId?: string | null;
  memberActionError?: string | null;
  onOpenJoinRequests?: () => void;
  onChangeRank?: (member: RoomMemberRecord, nextRank: string) => void;
  onRemoveMember?: (member: RoomMemberRecord) => void;
  // SPEC-CHATAPI-1.0.0 §9 F5: «تغيير أيقونتي في هذه الغرفة» — the
  // viewer picks a free preset icon; used ones are greyed out.
  activeMemberId?: string;
  activeMemberIconId?: string;
  usedIconIds?: string[];
  myIconTaken?: boolean;
  iconBusy?: boolean;
  iconError?: string | null;
  onChangeIcon?: (iconId: string) => void;
}

export function RoomMembersPanel({
  entries,
  onClose,
  members,
  isCreator,
  activeRanks,
  pendingRequestsCount,
  memberBusyId,
  memberActionError,
  onOpenJoinRequests,
  onChangeRank,
  onRemoveMember,
  activeMemberId,
  activeMemberIconId,
  usedIconIds,
  myIconTaken,
  iconBusy,
  iconError,
  onChangeIcon,
}: RoomMembersPanelProps) {
  const onlineCount = entries.filter((entry) => entry.isOnline).length;
  const memberById = new Map<string, RoomMemberRecord>();
  for (const m of members ?? []) {
    memberById.set(m.id, m);
  }
  const showCreatorControls = Boolean(
    isCreator && members && onChangeRank && onRemoveMember
  );
  return (
    <div
      id="room-members-panel"
      role="region"
      aria-label="لوحة أعضاء الغرفة"
      className="mt-6 pt-5 border-t border-sky-400/20 space-y-5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-display font-bold text-base sm:text-lg text-white">
          <Users className="w-5 h-5 text-[#00b4ff]" aria-hidden="true" />
          <h2>أعضاء الغرفة</h2>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {isCreator && onOpenJoinRequests && (
            <button
              type="button"
              onClick={onOpenJoinRequests}
              className="min-h-[36px] px-3 py-1 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors"
            >
              <UserCheck className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
              <span>
                طلبات الدخول
                {pendingRequestsCount !== undefined && pendingRequestsCount > 0
                  ? ` (${pendingRequestsCount})`
                  : ''}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق لوحة الأعضاء"
            className="min-h-[36px] min-w-[36px] px-2.5 py-1 rounded-xl border border-sky-400/30 bg-[#050d20] text-slate-300 hover:text-white hover:border-[#00b4ff] inline-flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {memberActionError && (
        <div
          role="alert"
          className="rounded-xl p-3 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
        >
          {memberActionError}
        </div>
      )}

      {/* SPEC-CHATAPI-1.0.0 §9 F5: change my icon in this room — one
          preset icon per member; used ones are greyed out. */}
      {activeMemberId && onChangeIcon && usedIconIds !== undefined && (
        <div className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4 space-y-3">
          <h3 className="font-display font-bold text-sm text-sky-300">
            تغيير أيقونتي في هذه الغرفة
          </h3>
          {myIconTaken && (
            <p
              role="alert"
              className="text-xs sm:text-sm text-amber-200 rounded-lg bg-amber-950/40 border border-amber-400/40 p-2.5"
            >
              أيقونتك الحالية مستخدمة من عضو آخر في هذه الغرفة — اختر أيقونة
              حرة من الأسفل حتى تميَّز عنهم.
            </p>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {PRESET_AVATAR_ICONS.map((item) => {
              const isMine = activeMemberIconId === item.id;
              const usedByOther =
                usedIconIds.includes(item.id) && !isMine;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={isMine}
                  disabled={usedByOther || iconBusy}
                  title={usedByOther ? 'مستخدمة من عضو آخر' : item.label}
                  onClick={() => onChangeIcon(item.id)}
                  className={`min-h-[44px] px-2.5 py-2 rounded-xl border text-right flex items-center gap-2 transition-colors ${
                    isMine
                      ? 'bg-[#0b1f44] border-[#00b4ff] text-white'
                      : usedByOther
                        ? 'bg-[#050d20]/50 border-sky-400/10 text-slate-500 opacity-55 cursor-not-allowed'
                        : 'bg-[#050d20] border-sky-400/20 text-slate-300 hover:border-sky-400/45 hover:text-white'
                  }`}
                >
                  <span
                    className={`w-7 h-7 rounded-lg border inline-flex items-center justify-center shrink-0 ${item.bgClass} ${item.borderClass} ${item.textClass}`}
                  >
                    <PresetAvatarGlyph iconId={item.id} className="w-4 h-4" />
                  </span>
                  <span className="text-xs font-semibold truncate">
                    {item.label}
                  </span>
                  {usedByOther && (
                    <span className="text-[10px] font-bold text-slate-400 shrink-0">
                      مستخدمة
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {iconError && (
            <p role="alert" className="text-xs sm:text-sm text-rose-200">
              {iconError}
            </p>
          )}
        </div>
      )}

      <div className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display font-bold text-sm text-sky-300">
            كل الأعضاء
          </h3>
          <span className="text-xs font-mono-tabular text-slate-400">
            {entries.length}
          </span>
        </div>
        <p className="text-xs text-emerald-200/80 flex items-center gap-1.5">
          <span
            className="w-2 h-2 rounded-full bg-emerald-400 inline-block"
            aria-hidden="true"
          />
          <span>
            متواجدون الآن: {onlineCount} من {entries.length}
          </span>
        </p>

        {entries.length === 0 ? (
          <p className="text-xs sm:text-sm text-slate-400">
            لا يوجد أعضاء مسجلون بعد.
          </p>
        ) : (
          <ul className="space-y-2">
            {entries.map((entry) => {
              const record = memberById.get(entry.memberId);
              const isBusy = memberBusyId === entry.memberId;
              const showControls =
                showCreatorControls && record && !entry.isCreator;
              return (
                <li
                  key={entry.memberId}
                  className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl bg-[#071127]/80 border border-sky-400/15 px-3 py-2"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MemberAvatar
                      name={entry.name}
                      avatarType={entry.avatarType}
                      avatarIcon={entry.avatarIcon}
                      avatarUrl={entry.avatarUrl}
                      size="sm"
                      online={entry.isOnline}
                    />
                    <div className="min-w-0">
                      <p className="font-display font-bold text-sm text-slate-100 truncate">
                        {entry.name}
                      </p>
                      <p className="text-xs text-amber-300 font-semibold truncate">
                        {entry.rank}
                        {entry.isCreator && (
                          <span className="text-emerald-300"> · منشئ الغرفة</span>
                        )}
                      </p>
                    </div>
                  </div>

                  {showControls && (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label={`تغيير رتبة ${entry.name}`}
                        value={entry.rank}
                        onChange={(e) =>
                          onChangeRank!(record, e.target.value)
                        }
                        disabled={isBusy}
                        className="min-h-[38px] px-3 py-1 rounded-xl bg-[#071127] border border-sky-400/30 text-white text-xs sm:text-sm focus:border-[#00b4ff] focus:outline-none"
                      >
                        {(activeRanks ?? [entry.rank]).map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        onClick={() => onRemoveMember!(record)}
                        disabled={isBusy}
                        className="min-h-[38px] px-3 py-1 rounded-xl border border-rose-400/40 bg-rose-950/40 hover:bg-rose-900/60 text-rose-100 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                      >
                        <UserMinus className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>إخراج</span>
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
