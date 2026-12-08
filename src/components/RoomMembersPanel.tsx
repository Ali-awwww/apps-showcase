import { Users, X } from 'lucide-react';
import type { RoomMemberPanelEntry } from '../lib/presence';
import { MemberAvatar } from './MemberAvatar';

interface RoomMembersPanelProps {
  online: RoomMemberPanelEntry[];
  others: RoomMemberPanelEntry[];
  onClose: () => void;
}

export function RoomMembersPanel({
  online,
  others,
  onClose,
}: RoomMembersPanelProps) {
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
        <button
          type="button"
          onClick={onClose}
          aria-label="إغلاق لوحة الأعضاء"
          className="min-h-[36px] min-w-[36px] px-2.5 py-1 rounded-xl border border-sky-400/30 bg-[#050d20] text-slate-300 hover:text-white hover:border-[#00b4ff] inline-flex items-center justify-center transition-colors"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-xl bg-[#050d20]/85 border border-emerald-400/25 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display font-bold text-sm text-emerald-300 inline-flex items-center gap-2">
              <span
                className="w-2.5 h-2.5 rounded-full bg-emerald-400 inline-block"
                aria-hidden="true"
              />
              <span>متواجدون الآن</span>
            </h3>
            <span className="text-xs font-mono-tabular text-emerald-200/80">
              {online.length}
            </span>
          </div>

          {online.length === 0 ? (
            <p className="text-xs sm:text-sm text-slate-400">
              لا يوجد أعضاء متواجدون الآن.
            </p>
          ) : (
            <ul className="space-y-2">
              {online.map((entry) => (
                <li
                  key={entry.memberId}
                  className="flex items-center justify-between gap-2 rounded-xl bg-[#081530]/80 border border-sky-400/15 px-3 py-2"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MemberAvatar
                      name={entry.name}
                      avatarType={entry.avatarType}
                      avatarIcon={entry.avatarIcon}
                      avatarUrl={entry.avatarUrl}
                      size="sm"
                      online
                    />
                    <div className="min-w-0">
                      <p className="font-display font-bold text-sm text-white truncate">
                        {entry.name}
                      </p>
                      <p className="text-xs text-amber-300 font-semibold truncate">
                        {entry.rank}
                      </p>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display font-bold text-sm text-sky-300">
              كل الأعضاء
            </h3>
            <span className="text-xs font-mono-tabular text-slate-400">
              {others.length}
            </span>
          </div>

          {others.length === 0 ? (
            <p className="text-xs sm:text-sm text-slate-400">
              {online.length > 0
                ? 'كل الأعضاء متواجدون الآن.'
                : 'لا يوجد أعضاء مسجلون بعد.'}
            </p>
          ) : (
            <ul className="space-y-2">
              {others.map((entry) => (
                <li
                  key={entry.memberId}
                  className="flex items-center justify-between gap-2 rounded-xl bg-[#071127]/80 border border-sky-400/15 px-3 py-2"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MemberAvatar
                      name={entry.name}
                      avatarType={entry.avatarType}
                      avatarIcon={entry.avatarIcon}
                      avatarUrl={entry.avatarUrl}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <p className="font-display font-bold text-sm text-slate-100 truncate">
                        {entry.name}
                      </p>
                      <p className="text-xs text-amber-300 font-semibold truncate">
                        {entry.rank}
                      </p>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
