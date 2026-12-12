import {
  LAYOUT_MODE_OPTIONS,
  parseLayoutMode,
  type LayoutMode,
} from '../lib/layoutMode';

interface LayoutModeSwitcherProps {
  mode: LayoutMode;
  onChange: (mode: LayoutMode) => void;
}

// Preview switcher: try the phone / tablet / laptop layout from any
// screen. «تلقائي» follows the real screen (the default).
export function LayoutModeSwitcher({ mode, onChange }: LayoutModeSwitcherProps) {
  return (
    <label className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[40px] px-2.5 py-1.5 text-xs sm:text-sm font-semibold text-sky-200 bg-[#081530] border border-sky-400/35 rounded-lg whitespace-nowrap shrink-0">
      <span>العرض</span>
      <select
        aria-label="وضع العرض"
        value={mode}
        onChange={(e) => onChange(parseLayoutMode(e.target.value))}
        className="bg-transparent text-sky-100 font-semibold outline-none cursor-pointer"
      >
        {LAYOUT_MODE_OPTIONS.map((option) => (
          <option key={option.value} value={option.value} className="bg-[#081530]">
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
