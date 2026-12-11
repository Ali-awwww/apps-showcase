// SPEC-LAUNCH-ITEM3 §4 — self-service account delete, shown on the
// account page. Two-step confirmation (button, then type your username
// to confirm) so a stray tap can never delete an account. The server
// deletes the D1 rows + the Firebase Auth login; a room creator is
// blocked with the room names (409), because deleting a room would
// destroy the other members' chats.
import { AlertTriangle, CheckCircle2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  DeleteOwnAccountBlockedError,
  deleteOwnAccount,
  type BlockingRoom,
} from '../services/account';
import { logoutAccount } from '../services/auth';

interface DeleteAccountSectionProps {
  username: string;
  onAccountDeleted: () => void;
}

type Step = 'idle' | 'confirming' | 'deleting' | 'done';

export function DeleteAccountSection({
  username,
  onAccountDeleted,
}: DeleteAccountSectionProps) {
  const [step, setStep] = useState<Step>('idle');
  const [typedName, setTypedName] = useState('');
  const [blockedRooms, setBlockedRooms] = useState<BlockingRoom[] | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const hasUsername = username.trim().length > 0;
  const nameMatches =
    hasUsername &&
    typedName.trim().toLowerCase() === username.trim().toLowerCase();

  const handleConfirm = async () => {
    if (step !== 'confirming' || !nameMatches) return;
    setStep('deleting');
    setBlockedRooms(null);
    setErrorMsg(null);
    try {
      await deleteOwnAccount();
      setStep('done');
      // The Auth user is gone server-side: sign out locally, then let
      // the parent navigate home. Best effort — the account is deleted
      // either way.
      try {
        await logoutAccount();
      } catch {
        // Ignore: the session is already dead server-side.
      }
      onAccountDeleted();
    } catch (err) {
      if (err instanceof DeleteOwnAccountBlockedError) {
        setBlockedRooms(err.rooms);
        setErrorMsg(err.message);
        setStep('idle');
        return;
      }
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر حذف الحساب حالياً. يرجى المحاولة مرة أخرى.'
      );
      setStep('idle');
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
        حذف الحساب نهائي ولا يمكن التراجع عنه. يُحذف فوراً: ملفك الشخصي،
        ومعرفك (فيصبح متاحاً للتسجيل من جديد)، وعضوياتك في الغرف، ورسائلك،
        وطلبات دخولك وقراراتك، ورموز الوكلاء وروابط webhooks، واشتراكات
        الدفع وإعدادات الإشعارات. ملفات الصور والفيديو التي أرفقتها تُحذف
        روابطها من سجلاتك، لكن الملفات نفسها تبقى في التخزين دون ارتباط
        بحسابك. التفاصيل في{' '}
        <a
          href="#/privacy"
          className="text-sky-300 hover:text-white underline"
        >
          سياسة الخصوصية
        </a>
        .
      </p>

      {blockedRooms && (
        <div
          role="alert"
          className="rounded-xl p-3.5 bg-amber-950/50 border border-amber-400/45 text-amber-100 text-sm space-y-2"
        >
          <p className="font-display font-bold flex items-start gap-2">
            <AlertTriangle
              className="w-4 h-4 text-amber-300 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <span>لا يمكن حذف حسابك قبل حذف غرفك</span>
          </p>
          <p className="leading-relaxed">
            {errorMsg ||
              'أنت منشئ الغرف التالية. حذف الغرفة يمحو محادثات أعضائها الآخرين، لذلك يتم حذف الغرف حالياً من المطور.'}
          </p>
          <ul className="list-disc pr-5 space-y-1">
            {blockedRooms.map((room) => (
              <li key={room.id}>{room.name}</li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => setBlockedRooms(null)}
            className="min-h-[42px] px-4 py-2 rounded-xl border border-amber-300/60 bg-amber-900/50 hover:bg-amber-800 text-white font-display font-bold text-xs sm:text-sm transition-colors"
          >
            فهمت
          </button>
        </div>
      )}

      {errorMsg && !blockedRooms && (
        <div
          role="alert"
          className="rounded-xl p-3.5 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
        >
          <p>{errorMsg}</p>
        </div>
      )}

      {step === 'done' ? (
        <div
          role="status"
          className="rounded-xl p-3.5 bg-emerald-950/50 border border-emerald-400/45 text-emerald-100 text-sm flex items-start gap-2.5"
        >
          <CheckCircle2
            className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <p>تم حذف حسابك نهائياً.</p>
        </div>
      ) : step === 'confirming' ? (
        <div className="rounded-xl p-4 bg-rose-950/40 border border-rose-400/40 space-y-3">
          <p className="text-sm text-rose-100 leading-relaxed font-semibold">
            تأكيد نهائي: سيُحذف حسابك وكل بياناتك الآن، ولا يمكن استرجاع
            أي شيء بعدها.
          </p>
          {!hasUsername ? (
            <p className="text-sm text-rose-100 leading-relaxed">
              معرف حسابك غير متوفر، فلا يمكن تأكيد الحذف من هنا — تواصل مع
              المطور.
            </p>
          ) : (
            <>
              <div className="space-y-1.5">
                <label
                  htmlFor="delete-account-confirm-input"
                  className="block text-sm font-semibold text-slate-100"
                >
                  اكتب معرفك «{username}» للتأكيد
                </label>
                <input
                  id="delete-account-confirm-input"
                  type="text"
                  dir="ltr"
                  autoComplete="off"
                  value={typedName}
                  onChange={(e) => setTypedName(e.target.value)}
                  placeholder={username}
                  className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleConfirm()}
                  disabled={!nameMatches}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-display font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                  <span>تأكيد الحذف النهائي</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStep('idle');
                    setTypedName('');
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-100 hover:text-white font-semibold text-sm transition-colors"
                >
                  إلغاء
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setStep('confirming');
            setErrorMsg(null);
          }}
          disabled={step === 'deleting'}
          className="min-h-[44px] px-4 py-2 rounded-xl border border-rose-400/40 bg-rose-950/40 hover:bg-rose-900/60 text-rose-100 font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
        >
          <Trash2 className="w-4 h-4" aria-hidden="true" />
          <span>
            {step === 'deleting' ? 'جاري حذف الحساب...' : 'حذف حسابي نهائياً'}
          </span>
        </button>
      )}
    </div>
  );
}
