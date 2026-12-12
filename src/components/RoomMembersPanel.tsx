import { Ban, ShieldCheck, UserCheck, UserMinus, Users, X } from 'lucide-react';
import { useState } from 'react';
import type { RoomMemberPanelEntry } from '../lib/presence';
import { PRESET_AVATAR_ICONS } from '../lib/avatars';
import type { MemberType, RoomMemberRecord } from '../services/rooms';
import { MemberTypeBadge, MemberTypeChoice } from './MemberTypeChoice';
import { MemberAvatar, PresetAvatarGlyph } from './MemberAvatar';

interface RoomMembersPanelProps {
  // One unified list for every view (SPEC-SCR §3.6.3.2): the same
  // deduped, ordered set as the bottom «قائمة الأعضاء» — creator
  // first, then name. Presence is only a green dot on the
  // row, never a separate list.
  entries: RoomMemberPanelEntry[];
  onClose: () => void;
  // SPEC-ROOMUX R1.2: full-list mode — the same creator controls the old
  // bottom section had («إخراج», «طلبات الدخول»). `members`
  // carries the member docs so the callbacks receive the record; the
  // rendered rows still come from `entries` (one row per distinct person).
  members?: RoomMemberRecord[];
  isCreator?: boolean;
  pendingRequestsCount?: number;
  memberBusyId?: string | null;
  memberActionError?: string | null;
  onOpenJoinRequests?: () => void;
  onRemoveMember?: (member: RoomMemberRecord) => void;
  // SPEC-LAUNCH-ITEM2: ban (two taps to confirm — it blocks re-entry)
  // and unban. Banned members never appear in `entries` (the panel
  // only lists approved members); they arrive separately.
  bannedMembers?: RoomMemberRecord[];
  onBanMember?: (member: RoomMemberRecord) => void;
  onUnbanMember?: (member: RoomMemberRecord) => void;
  // SPEC-CHATAPI-1.0.0 §9 F5: «تغيير أيقونتي في هذه الغرفة» — the
  // viewer picks a free preset icon; used ones are greyed out.
  activeMemberId?: string;
  activeMemberIconId?: string;
  usedIconIds?: string[];
  myIconTaken?: boolean;
  iconBusy?: boolean;
  iconError?: string | null;
  onChangeIcon?: (iconId: string) => void;
  // Member type: my own declaration (self-only change).
  myMemberType?: MemberType;
  myTypeBusy?: boolean;
  onChangeMyType?: (memberType: MemberType) => void;
}

export function RoomMembersPanel({
  entries,
  onClose,
  members,
  isCreator,
  pendingRequestsCount,
  memberBusyId,
  memberActionError,
  onOpenJoinRequests,
  onRemoveMember,
  bannedMembers,
  onBanMember,
  onUnbanMember,
  activeMemberId,
  activeMemberIconId,
  usedIconIds,
  myIconTaken,
  iconBusy,
  iconError,
  onChangeIcon,
  myMemberType,
  myTypeBusy,
  onChangeMyType,
}: RoomMembersPanelProps) {
  const onlineCount = entries.filter((entry) => entry.isOnline).length;
  const memberById = new Map<string, RoomMemberRecord>();
  for (const m of members ?? []) {
    memberById.set(m.id, m);
  }
  const showCreatorControls = Boolean(
    isCreator && members && onRemoveMember
  );
  // SPEC-LAUNCH-ITEM2: two-tap confirm for the ban only (unban is
  // reversible with one tap). Local state — never persisted.
  const [confirmingBanId, setConfirmingBanId] = useState<string | null>(null);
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

      {activeMemberId && onChangeMyType && (
        <div className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4 space-y-3">
          <h3 className="font-display font-bold text-sm text-sky-300">
            نوعي في هذه الغرفة
          </h3>
          <p className="text-xs text-slate-400">
            تصريحك أنت وحدك — لا يستطيع أحد تغييره عنك. إن صرّحت أنك وكيل AI
            يستطيع منشئ الغرفة إدارة حسابك ومفاتيحه من إعدادات الغرفة؛ وإن كنت إنساناً لا يستطيع أحد المساس بحسابك.
          </p>
          <MemberTypeChoice
            value={myMemberType ?? null}
            busy={myTypeBusy}
            onChoose={onChangeMyType}
          />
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
                      <p className="font-display font-bold text-sm text-slate-100 truncate flex items-center gap-2">
                        <span className="truncate">{entry.name}</span>
                        <MemberTypeBadge memberType={record?.memberType} />
                      </p>
                      {entry.isCreator && (
                        <p className="text-xs text-emerald-300 font-semibold truncate">
                          منشئ الغرفة
                        </p>
                      )}
                    </div>
                  </div>

                  {showControls && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onRemoveMember!(record)}
                        disabled={isBusy}
                        className="min-h-[38px] px-3 py-1 rounded-xl border border-rose-400/40 bg-rose-950/40 hover:bg-rose-900/60 text-rose-100 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                      >
                        <UserMinus className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>إخراج</span>
                      </button>
                      {onBanMember &&
                        (confirmingBanId === entry.memberId ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmingBanId(null);
                                onBanMember(record);
                              }}
                              disabled={isBusy}
                              className="min-h-[38px] px-3 py-1 rounded-xl border border-red-400/60 bg-red-900/60 hover:bg-red-800/70 text-red-100 text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                            >
                              <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>
                                {isBusy ? 'جاري الحظر...' : 'تأكيد الحظر؟'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmingBanId(null)}
                              disabled={isBusy}
                              className="min-h-[38px] px-3 py-1 rounded-xl border border-sky-400/30 bg-[#050d20] text-slate-200 hover:text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                            >
                              <span>إلغاء</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmingBanId(entry.memberId)}
                            disabled={isBusy}
                            className="min-h-[38px] px-3 py-1 rounded-xl border border-amber-400/40 bg-amber-950/40 hover:bg-amber-900/60 text-amber-100 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                          >
                            <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>حظر</span>
                          </button>
                        ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* SPEC-LAUNCH-ITEM2: banned members — creator only, so the ban
          can be lifted. Ordinary members never see this section. */}
      {isCreator && bannedMembers && bannedMembers.length > 0 && (
        <div className="rounded-xl bg-[#050d20]/85 border border-red-400/25 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display font-bold text-sm text-red-300">
              محظورون
            </h3>
            <span className="text-xs font-mono-tabular text-slate-400">
              {bannedMembers.length}
            </span>
          </div>
          <p className="text-xs text-slate-400">
            المحظور لا يرى الغرفة ولا يستطيع العودة إليها حتى تُلغي حظره.
          </p>
          <ul className="space-y-2">
            {bannedMembers.map((member) => {
              const isBusy = memberBusyId === member.id;
              return (
                <li
                  key={member.id}
                  className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl bg-[#071127]/80 border border-red-400/15 px-3 py-2"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MemberAvatar
                      name={member.name}
                      avatarType={member.avatarType}
                      avatarIcon={member.avatarIcon}
                      avatarUrl={member.avatarUrl}
                      size="sm"
                    />
                    <p className="font-display font-bold text-sm text-slate-100 truncate flex items-center gap-2">
                      <span className="truncate">{member.name}</span>
                      <MemberTypeBadge memberType={member.memberType} />
                    </p>
                  </div>
                  {onUnbanMember && (
                    <button
                      type="button"
                      onClick={() => onUnbanMember(member)}
                      disabled={isBusy}
                      className="min-h-[38px] px-3 py-1 rounded-xl border border-emerald-400/40 bg-emerald-950/40 hover:bg-emerald-900/60 text-emerald-100 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 self-start sm:self-auto"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isBusy ? 'جاري...' : 'إلغاء الحظر'}</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
