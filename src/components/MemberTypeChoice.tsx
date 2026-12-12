// Member type declaration UI (2026-12-12): one clear choice —
// «إنسان» or «وكيل AI». Used on the join screen, the join-request
// form, the existing-member blocking prompt, and the own-type change
// in the members panel. The declaration is the member's own; nobody
// else can set it (server-enforced).
import { Bot, User } from 'lucide-react';
import type { MemberType } from '../services/rooms';

export function MemberTypeBadge({ memberType }: { memberType?: MemberType }) {
  if (memberType !== 'human' && memberType !== 'ai') return null;
  const isAi = memberType === 'ai';
  return (
    <span
      className={`inline-flex items-center gap-1 shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-bold ${
        isAi
          ? 'border-violet-400/45 bg-violet-950/50 text-violet-200'
          : 'border-emerald-400/35 bg-emerald-950/40 text-emerald-200'
      }`}
    >
      {isAi ? (
        <Bot className="w-3 h-3" aria-hidden="true" />
      ) : (
        <User className="w-3 h-3" aria-hidden="true" />
      )}
      <span>{isAi ? 'وكيل AI' : 'إنسان'}</span>
    </span>
  );
}

interface MemberTypeChoiceProps {
  // Currently selected type (form mode), or null/undefined.
  value?: MemberType | null;
  onChoose: (memberType: MemberType) => void;
  busy?: boolean;
}

export function MemberTypeChoice({ value, onChoose, busy }: MemberTypeChoiceProps) {
  const options: Array<{
    type: MemberType;
    label: string;
    hint: string;
    icon: typeof User;
  }> = [
    {
      type: 'human',
      label: 'إنسان',
      hint: 'أنا شخص أشارك بنفسي في هذه الغرفة.',
      icon: User,
    },
    {
      type: 'ai',
      label: 'وكيل AI',
      hint: 'هذا الحساب وكيل ذكاء اصطناعي، ومنشئ الغرفة يدير مفاتيحه.',
      icon: Bot,
    },
  ];
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="group" aria-label="نوع العضو">
      {options.map((option) => {
        const selected = value === option.type;
        const Icon = option.icon;
        return (
          <button
            key={option.type}
            type="button"
            aria-pressed={selected}
            disabled={busy}
            onClick={() => onChoose(option.type)}
            className={`min-h-[64px] px-4 py-3 rounded-2xl border text-right flex items-start gap-3 transition-colors disabled:opacity-60 ${
              selected
                ? 'bg-[#0b1f44] border-[#00b4ff] text-white shadow-[0_0_14px_rgba(0,180,255,0.22)]'
                : 'bg-[#050d20]/85 border-sky-400/25 text-slate-200 hover:border-sky-400/50 hover:text-white'
            }`}
          >
            <span className="w-9 h-9 rounded-xl border border-sky-400/30 bg-[#081530] inline-flex items-center justify-center shrink-0">
              <Icon className="w-5 h-5 text-[#00b4ff]" aria-hidden="true" />
            </span>
            <span className="min-w-0">
              <span className="block font-display font-bold text-base">
                {option.label}
              </span>
              <span className="block text-xs sm:text-sm text-slate-400 leading-relaxed">
                {option.hint}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
