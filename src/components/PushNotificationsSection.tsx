// SPEC-NOTIF-1.1.0 §9 F4 / §10-1 (B7) — the «الإشعارات» section on
// AccountPage: the per-user master switch + the browser permission
// state in plain words. Hidden entirely when the browser has no Push
// support (F1). A refusal is never re-asked automatically — the line
// below explains how to re-enable it from the browser settings.
import { useEffect, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import {
  getPushPermission,
  getPushSettings,
  isPushSupported,
  setPushEnabled,
} from '../services/pushNotifications';

function permissionLabel(permission: NotificationPermission | 'unsupported'): string {
  switch (permission) {
    case 'granted':
      return 'إذن المتصفح: ممنوح — تصلك الإشعارات على هذا الجهاز.';
    case 'denied':
      return 'إذن المتصفح: مرفوض — لإعادة التفعيل افتح إعدادات المتصفح لهذا الموقع واسمح بالإشعارات.';
    case 'default':
      return 'إذن المتصفح: غير مطلوب بعد — يُطلب بعد انضمامك لأول غرفة.';
    default:
      return '';
  }
}

export function PushNotificationsSection() {
  const [supported] = useState(() => isPushSupported());
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getPushPermission()
  );
  const [enabled, setEnabled] = useState(true);
  const [subscribed, setSubscribed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    setLoading(true);
    getPushSettings()
      .then((s) => {
        if (cancelled) return;
        setEnabled(s.enabled);
        setSubscribed(s.subscribed);
        setPermission(getPushPermission());
        setError('');
      })
      .catch(() => {
        if (!cancelled) setError('تعذر قراءة إعدادات الإشعارات حالياً.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [supported]);

  if (!supported) return null;

  const toggle = async () => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const next = await setPushEnabled(!enabled);
      setEnabled(next.enabled);
      setSubscribed(next.subscribed);
      setPermission(getPushPermission());
    } catch {
      setError('تعذر تغيير إعداد الإشعارات حالياً.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="cyber-card rounded-2xl p-6 sm:p-8 space-y-4">
      <div className="space-y-1 pb-3 border-b border-sky-400/15">
        <h2 className="font-display text-xl font-bold text-white">الإشعارات</h2>
        <p className="text-xs sm:text-sm text-slate-300">
          إشعار على جهازك حين تصل رسالة جديدة في غرفك — حتى والموقع مغلق. عنوانه
          اسم المرسل والغرفة فقط، ونصه «رسالة جديدة» بلا معاينة.
        </p>
      </div>

      {loading ? (
        <p className="text-sm text-slate-400 py-2">جاري قراءة إعدادات الإشعارات...</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {enabled ? (
                <Bell className="w-5 h-5 text-[#00b4ff]" aria-hidden="true" />
              ) : (
                <BellOff className="w-5 h-5 text-slate-400" aria-hidden="true" />
              )}
              <div>
                <p className="font-bold text-white text-sm sm:text-base">
                  {enabled ? 'الإشعارات مفعّلة' : 'الإشعارات متوقفة'}
                </p>
                <p className="text-xs text-slate-400">
                  {subscribed
                    ? 'هذا الجهاز مشترك في الإشعارات.'
                    : 'هذا الجهاز غير مشترك بعد — فعّل المفتاح للاشتراك.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="تشغيل الإشعارات أو إيقافها"
              onClick={() => void toggle()}
              disabled={saving}
              className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border transition-colors disabled:opacity-60 ${
                enabled
                  ? 'bg-[#00b4ff] border-[#00b4ff]'
                  : 'bg-slate-700 border-slate-600'
              }`}
            >
              <span
                className={`inline-block h-6 w-6 transform rounded-full bg-white shadow transition-transform ${
                  enabled ? 'translate-x-7' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <p className="text-xs sm:text-sm text-slate-300">{permissionLabel(permission)}</p>
          {error && <p className="text-sm text-rose-300">{error}</p>}
        </>
      )}
    </section>
  );
}
