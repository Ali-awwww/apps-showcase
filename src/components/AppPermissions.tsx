// Launch item 4 (SPEC-LAUNCH-ITEM4): the «الصلاحيات» section, the
// sideloading warning, and the «إبلاغ عن مشكلة» button — all shown on
// every app detail page. No new backend: a problem report opens the
// app repo's GitHub Issues page (the existing channel — Issues are
// enabled on the repos; see SPEC §2).
import { AlertTriangle, Flag, ShieldCheck } from 'lucide-react';
import type { AppPermission } from '../types/app';
import { GITHUB_OWNER } from '../data/apps';

export function AppPermissions({
  permissions,
}: {
  permissions?: AppPermission[];
}) {
  // undefined = not filled yet: render nothing, never an empty box.
  if (permissions === undefined) {
    return null;
  }
  return (
    <div className="space-y-3">
      <h2 className="font-display text-sm font-bold text-sky-300">
        الصلاحيات
      </h2>
      {permissions.length === 0 ? (
        <p className="text-sm sm:text-[15px] text-slate-200 leading-relaxed">
          هذا التطبيق لا يحتاج أي صلاحية حساسة — يعمل دون اتصال بالإنترنت
          تماماً، فلا بيانات تغادر جهازك.
        </p>
      ) : (
        <ul className="space-y-3" dir="auto">
          {permissions.map((permission) => (
            <li
              key={permission.id}
              className="flex items-start gap-3 text-sm sm:text-[15px] text-slate-200 leading-relaxed"
            >
              <ShieldCheck
                className="w-4 h-4 text-[#00b4ff] shrink-0 mt-1"
                aria-hidden="true"
              />
              <span>
                <span className="font-bold text-white">
                  {permission.title}:{' '}
                </span>
                {permission.why}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SideloadWarning() {
  return (
    <div
      role="note"
      className="flex items-start gap-3 p-3.5 rounded-xl bg-amber-950/40 border border-amber-400/40 text-amber-100"
    >
      <AlertTriangle
        className="w-5 h-5 text-amber-300 shrink-0 mt-0.5"
        aria-hidden="true"
      />
      <p className="text-sm min-w-0 leading-relaxed">
        تنبيه: هذا الملف من خارج Google Play — نزّله من هذه المنصة الرسمية
        فقط، ولا تثبّت نسخة وصلتك من أي مكان آخر.
      </p>
    </div>
  );
}

export function ReportIssueButton({ repo }: { repo: string }) {
  return (
    <a
      href={`https://github.com/${GITHUB_OWNER}/${encodeURIComponent(repo)}/issues/new`}
      target="_blank"
      rel="noopener noreferrer"
      className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#071530] border border-sky-400/35 hover:border-[#00b4ff] text-sky-200 hover:text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
    >
      <Flag className="w-4 h-4 shrink-0" aria-hidden="true" />
      <span>إبلاغ عن مشكلة</span>
    </a>
  );
}
