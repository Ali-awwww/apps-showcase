import {
  ArrowRight,
  Ban,
  CheckCircle2,
  ClipboardList,
  Flag,
  KeyRound,
  MessageSquare,
  RefreshCw,
  Save,
  Search,
  Settings,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { DevBotTokensPanel } from '../components/DevBotTokensPanel';
import { RoomMessageMedia } from '../components/RoomMessageMedia';
import {
  isDeveloperSession,
  type AuthSessionState,
  type UserRoomRole,
} from '../services/auth';
import {
  developerDeleteMessage,
  developerDeleteRoom,
  developerDeleteUser,
  developerSetAccountStatus,
  developerUpdateRoomSettings,
  fetchDeveloperDashboardData,
  fetchDeveloperMessageLimit,
  fetchDeveloperReports,
  fetchDeveloperRoomMessages,
  formatReportReasonLabel,
  filterDeveloperAccounts,
  filterDeveloperRooms,
  formatDeveloperActionLabel,
  updateDeveloperMessageLimit,
  DeveloperDeleteUserBlockedError,
  type DeveloperDashboardData,
  type DeveloperLogAction,
  type DeveloperReportsData,
  type DeveloperRoomBudget,
  type DeveloperRoomSummary,
  type DeveloperUserSummary,
} from '../services/developer';
import { ApiError } from '../services/apiClient';
import {
  generateRoomCode,
  MESSAGE_CONSTRAINTS,
  normalizeRoomCode,
  ROOM_CONSTRAINTS,
  type RoomMessageRecord,
} from '../services/rooms';

interface DeveloperPageProps {
  authSession: AuthSessionState;
  onBackRooms: () => void;
  onBackHome: () => void;
}

type DeveloperTab =
  | 'rooms'
  | 'accounts'
  | 'reports'
  | 'logs'
  | 'bot-tokens'
  | 'message-limit';

// SPEC-DELUSER-FIX2 R5 — build stamp, injected by Vite at build time
// (vite.config.ts `define`). The typeof guard keeps bun test / plain
// tsx working, where there is no Vite define: the stamp reads 'dev'.
const BUILD_VERSION =
  typeof __APP_BUILD_VERSION__ !== 'undefined'
    ? __APP_BUILD_VERSION__
    : 'dev';
const BUILD_TIME =
  typeof __APP_BUILD_TIME__ !== 'undefined' ? __APP_BUILD_TIME__ : '';

function formatDateTime(date: Date | null): string {
  if (!date) return 'غير محدد';
  try {
    return new Intl.DateTimeFormat('ar-SA', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function formatRoleBadge(role: UserRoomRole): string {
  switch (role) {
    case 'creator':
      return 'منشئ';
    case 'member':
      return 'عضو';
    case 'pending':
      return 'طلب معلق';
    case 'rejected':
      return 'مرفوض';
    case 'removed':
      return 'تم الإخراج';
  }
}

function getActionBadgeClasses(action: DeveloperLogAction): string {
  switch (action) {
    case 'delete_room':
    case 'delete_message':
    case 'delete_user':
      return 'bg-rose-950/60 border-rose-400/40 text-rose-200';
    case 'suspend_user':
      return 'bg-amber-950/60 border-amber-400/40 text-amber-200';
    case 'reactivate_user':
      return 'bg-emerald-950/60 border-emerald-400/40 text-emerald-200';
    case 'update_room_settings':
      return 'bg-sky-950/60 border-sky-400/40 text-sky-200';
  }
}

function extractReadableError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) {
    try {
      const parsed = JSON.parse(err.message) as { error?: string };
      if (parsed?.error) {
        return `${fallback}: ${parsed.error}`;
      }
    } catch {
      return err.message;
    }
  }
  return fallback;
}

export function DeveloperPage({
  authSession,
  onBackRooms,
  onBackHome,
}: DeveloperPageProps) {
  const isAuthorizedDeveloper = isDeveloperSession(authSession);

  const [activeTab, setActiveTab] = useState<DeveloperTab>('rooms');
  const [data, setData] = useState<DeveloperDashboardData | null>(null);
  const [reportsData, setReportsData] =
    useState<DeveloperReportsData | null>(null);
  const [reportsError, setReportsError] = useState<string | null>(null);
  // Global daily message limit + exempt accounts (developer-set).
  const [limitInput, setLimitInput] = useState('2000');
  const [exemptUids, setExemptUids] = useState<string[]>([]);
  const [budgetRooms, setBudgetRooms] = useState<DeveloperRoomBudget[]>([]);
  const [roomBudgetInputs, setRoomBudgetInputs] = useState<Record<string, string>>({});
  const [limitError, setLimitError] = useState<string | null>(null);
  const [isSavingLimit, setIsSavingLimit] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  // SPEC-DELUSER-FIX2 R3 — per-account result notices, rendered INLINE
  // inside the acted-on account card (the page-level banner above is
  // only a secondary copy). Keyed by uid; userNoticeTarget is the uid
  // most recently set, which the scroll effect below brings into view.
  const [userNotices, setUserNotices] = useState<
    Record<string, { kind: 'success' | 'error'; text: string }>
  >({});
  const [userNoticeTarget, setUserNoticeTarget] = useState<string | null>(
    null
  );
  const userNoticeRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const setUserNotice = (
    uid: string,
    notice: { kind: 'success' | 'error'; text: string } | null
  ) => {
    setUserNotices((prev) => {
      if (!notice) {
        const next = { ...prev };
        delete next[uid];
        return next;
      }
      return { ...prev, [uid]: notice };
    });
    setUserNoticeTarget(notice ? uid : null);
  };

  const [roomSearch, setRoomSearch] = useState('');
  const [accountSearch, setAccountSearch] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Confirm delete room inline state
  const [confirmDeleteRoomId, setConfirmDeleteRoomId] = useState<string | null>(
    null
  );

  // Confirm delete user inline state (same inline pattern as rooms)
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(
    null
  );
  const confirmDeleteUserRef = useRef<HTMLDivElement | null>(null);

  // SPEC-DELUSER-ROOMS §C3: the confirm box opens below the row's
  // buttons — scroll it into view so on a phone it is never left
  // below the fold.
  useEffect(() => {
    if (!confirmDeleteUserId) return;
    const el = confirmDeleteUserRef.current as unknown as {
      scrollIntoView?: unknown;
    } | null;
    if (el && typeof el.scrollIntoView === 'function') {
      (el.scrollIntoView as (opts?: { block?: string }) => void)({
        block: 'nearest',
      });
    }
  }, [confirmDeleteUserId]);

  // SPEC-DELUSER-FIX2 R3 — the inline notice scrolls into view where
  // the user tapped, so no outcome depends on being scrolled to the
  // top of the page.
  useEffect(() => {
    if (!userNoticeTarget) return;
    const el = userNoticeRefs.current[userNoticeTarget];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [userNoticeTarget, userNotices]);

  // Messages drawer/modal state for a selected room
  const [messagesRoom, setMessagesRoom] = useState<DeveloperRoomSummary | null>(
    null
  );
  const [roomMessages, setRoomMessages] = useState<RoomMessageRecord[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [confirmDeleteMsgId, setConfirmDeleteMsgId] = useState<string | null>(
    null
  );

  // Edit room settings drawer/modal state
  const [editingRoom, setEditingRoom] = useState<DeveloperRoomSummary | null>(
    null
  );
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editCode, setEditCode] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const loadDashboard = useCallback(async (): Promise<boolean> => {
    if (!isAuthorizedDeveloper) return false;
    setIsLoading(true);
    setLoadError(null);
    try {
      const [next, nextReports, nextLimit] = await Promise.all([
        fetchDeveloperDashboardData(),
        // Reports load beside the dashboard for the tab badge; a
        // reports failure never blocks the rest of the dashboard.
        fetchDeveloperReports().catch((err) => {
          setReportsError(
            extractReadableError(err, 'تعذر تحميل البلاغات.')
          );
          return null;
        }),
        fetchDeveloperMessageLimit().catch((err) => {
          setLimitError(extractReadableError(err, 'تعذر تحميل حد الإرسال.'));
          return null;
        }),
      ]);
      setData(next);
      if (nextReports) {
        setReportsData(nextReports);
        setReportsError(null);
      }
      if (nextLimit) {
        setLimitInput(String(nextLimit.limit));
        setExemptUids(nextLimit.exemptUids);
        setBudgetRooms(nextLimit.rooms);
        setRoomBudgetInputs(
          Object.fromEntries(
            nextLimit.rooms.map((r) => [
              r.roomId,
              r.dailyBudget === null ? '' : String(r.dailyBudget),
            ])
          )
        );
        setLimitError(null);
      }
      return true;
    } catch (err) {
      setLoadError(
        extractReadableError(
          err,
          'تعذر تحميل بيانات غرفة تحكم المطور. تحقق من الصلاحيات والاتصال.'
        )
      );
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [isAuthorizedDeveloper]);

  useEffect(() => {
    if (!isAuthorizedDeveloper) return;
    void loadDashboard();
  }, [isAuthorizedDeveloper, loadDashboard]);

  const handleSaveMessageLimit = async () => {
    const limit = Number(limitInput);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100000) {
      setLimitError('الحد اليومي يجب أن يكون عدداً بين 1 و100000.');
      return;
    }
    const roomBudgets: Array<{ roomId: string; budget: number | null }> = [];
    for (const room of budgetRooms) {
      const raw = (roomBudgetInputs[room.roomId] ?? '').trim();
      if (raw === '') {
        if (room.dailyBudget !== null) roomBudgets.push({ roomId: room.roomId, budget: null });
        continue;
      }
      const budget = Number(raw);
      if (!Number.isInteger(budget) || budget < 1 || budget > 100000) {
        setLimitError(`ميزانية غرفة «${room.name}» يجب أن تكون عدداً بين 1 و100000، أو فارغة للميزانية العامة.`);
        return;
      }
      if (budget !== room.dailyBudget) roomBudgets.push({ roomId: room.roomId, budget });
    }
    setIsSavingLimit(true);
    setLimitError(null);
    try {
      const saved = await updateDeveloperMessageLimit({ limit, exemptUids, roomBudgets });
      setLimitInput(String(saved.limit));
      setExemptUids(saved.exemptUids);
      setBudgetRooms(saved.rooms);
      setRoomBudgetInputs(
        Object.fromEntries(
          saved.rooms.map((r) => [
            r.roomId,
            r.dailyBudget === null ? '' : String(r.dailyBudget),
          ])
        )
      );
      setActionNotice({
        kind: 'success',
        text: `حُفظ حد الإرسال اليومي: ${saved.limit} رسالة، والمستثنون ${saved.exemptUids.length} حساب.`,
      });
    } catch (err) {
      setLimitError(extractReadableError(err, 'تعذر حفظ حد الإرسال.'));
    } finally {
      setIsSavingLimit(false);
    }
  };

  const filteredRooms = useMemo(
    () => (data ? filterDeveloperRooms(data.rooms, roomSearch) : []),
    [data, roomSearch]
  );

  const filteredAccounts = useMemo(
    () => (data ? filterDeveloperAccounts(data.accounts, accountSearch) : []),
    [data, accountSearch]
  );

  if (!isAuthorizedDeveloper || !authSession.profile) {
    return null;
  }

  const developerProfile = authSession.profile;

  const openRoomMessages = async (room: DeveloperRoomSummary) => {
    setMessagesRoom(room);
    setRoomMessages([]);
    setMessagesLoading(true);
    setMessagesError(null);
    setConfirmDeleteMsgId(null);
    try {
      const list = await fetchDeveloperRoomMessages(room.roomId);
      setRoomMessages(list);
    } catch (err) {
      setMessagesError(
        extractReadableError(err, 'تعذر تحميل رسائل هذه الغرفة.')
      );
    } finally {
      setMessagesLoading(false);
    }
  };

  const handleDeleteMessage = async (msg: RoomMessageRecord) => {
    if (!messagesRoom || busyKey) return;
    setBusyKey(`msg:${msg.id}`);
    setActionNotice(null);
    try {
      await developerDeleteMessage({
        roomId: messagesRoom.roomId,
        roomName: messagesRoom.name,
        message: msg,
        developer: developerProfile,
      });
      setRoomMessages((prev) => prev.filter((item) => item.id !== msg.id));
      setConfirmDeleteMsgId(null);
      setActionNotice({
        kind: 'success',
        text: `تم حذف الرسالة من غرفة «${messagesRoom.name}» وتسجيل الإجراء في السجل.`,
      });
      await loadDashboard();
    } catch (err) {
      setMessagesError(extractReadableError(err, 'تعذر حذف الرسالة.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteRoom = async (room: DeveloperRoomSummary) => {
    if (!data || busyKey) return;
    setBusyKey(`room:${room.roomId}`);
    setActionNotice(null);
    try {
      const result = await developerDeleteRoom({
        room,
        accounts: data.accounts,
        developer: developerProfile,
      });
      setConfirmDeleteRoomId(null);
      if (messagesRoom?.roomId === room.roomId) {
        setMessagesRoom(null);
      }
      if (editingRoom?.roomId === room.roomId) {
        setEditingRoom(null);
      }
      if (result.status === 'partial_failure') {
        const failureSummary = result.failures
          .map((f) =>
            f.remainingCount !== undefined
              ? `${f.scope} (متبقي ${f.remainingCount})`
              : f.scope
          )
          .join('، ');
        setActionNotice({
          kind: 'error',
          text: `تم حذف غرفة «${room.name}» وتسجيل الإجراء في السجل، لكن تعذر تنظيف بعض البقايا جزئياً (${failureSummary}).`,
        });
      } else {
        setActionNotice({
          kind: 'success',
          text: `تم حذف غرفة «${room.name}» بالكامل وتسجيل الإجراء في سجل المطور.`,
        });
      }
      await loadDashboard();
    } catch (err) {
      setActionNotice({
        kind: 'error',
        text: extractReadableError(err, 'تعذر حذف الغرفة.'),
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleAccountStatus = async (account: DeveloperUserSummary) => {
    if (busyKey || account.isDeveloper || account.uid === developerProfile.uid) {
      return;
    }
    const nextStatus = account.status === 'suspended' ? 'active' : 'suspended';
    setBusyKey(`user:${account.uid}`);
    setActionNotice(null);
    try {
      await developerSetAccountStatus({
        targetUser: account,
        nextStatus,
        developer: developerProfile,
      });
      setActionNotice({
        kind: 'success',
        text:
          nextStatus === 'suspended'
            ? `تم إيقاف حساب @${account.username} وتسجيل الإجراء في السجل.`
            : `تمت إعادة تفعيل حساب @${account.username} وتسجيل الإجراء في السجل.`,
      });
      await loadDashboard();
    } catch (err) {
      setActionNotice({
        kind: 'error',
        text: extractReadableError(err, 'تعذر تحديث حالة الحساب.'),
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteUser = async (account: DeveloperUserSummary) => {
    // SPEC-DELUSER-ROOMS §C1: a tap must never silently do nothing.
    // The confirm button is disabled on any busyKey (see the render
    // below); this guard is belt and braces — it reports instead of
    // returning silently.
    if (busyKey) {
      const notice = {
        kind: 'error' as const,
        text: 'جارٍ تنفيذ إجراء آخر، انتظر لحظة ثم أعد المحاولة.',
      };
      setActionNotice(notice);
      setUserNotice(account.uid, notice);
      return;
    }
    if (account.isDeveloper || account.uid === developerProfile.uid) {
      const notice = {
        kind: 'error' as const,
        text: 'لا يمكن حذف هذا الحساب.',
      };
      setActionNotice(notice);
      setUserNotice(account.uid, notice);
      return;
    }
    setBusyKey(`user:${account.uid}`);
    setActionNotice(null);
    setUserNotice(account.uid, null);
    try {
      await developerDeleteUser({
        targetUser: account,
        developer: developerProfile,
      });
      setConfirmDeleteUserId(null);
      // SPEC-DELUSER-FIX2 R4 — report success FIRST; the refresh runs
      // afterwards in the background and can only downgrade the notice
      // to the "reload to see the updated list" text, never block it.
      // A hung refresh used to leave the user on «جاري الحذف...»
      // forever even though the delete had succeeded.
      const notice = {
        kind: 'success' as const,
        text: `تم حذف حساب @${account.username} نهائياً وتسجيل الإجراء في السجل.`,
      };
      setActionNotice(notice);
      setUserNotice(account.uid, notice);
      void loadDashboard().then((refreshed) => {
        if (!refreshed) {
          const downgraded = {
            kind: 'success' as const,
            text: `${notice.text} أعد تحميل الصفحة لرؤية القائمة المحدّثة.`,
          };
          setActionNotice(downgraded);
          setUserNotice(account.uid, downgraded);
        }
      });
    } catch (err) {
      // SPEC-DELUSER-ROOMS §B4/C2: a 409 names the blocking rooms as
      // a list (not only inside the server message); every other
      // failure carries the server's reason verbatim.
      let text = extractReadableError(err, 'تعذر حذف الحساب.');
      if (
        err instanceof DeveloperDeleteUserBlockedError &&
        err.rooms.length > 0
      ) {
        const names = err.rooms.map((r) => `«${r.name}»`).join('، ');
        text = `${text} الغرف: ${names}.`;
      }
      // SPEC-DELUSER-FIX2 R1 — a timeout is ambiguous: the DELETE may
      // or may not have landed on the server. Say so explicitly and
      // point at the list / retry (the server is idempotent on retry:
      // a re-tap after a partial delete recovers via the
      // dev-user-delete-partial marker).
      if (err instanceof ApiError && err.code === 'timeout') {
        text =
          'انتهت مهلة الاتصال أثناء حذف الحساب — قد يكون الحذف تم أو لم يتم. تحقق من القائمة وأعد المحاولة.';
      }
      // SPEC-DELUSER-FIX2 §4 decision 4 — the client shows the Arabic
      // message PLUS the server reason code (e.g. … (sa_exchange)) so
      // the next diagnosis does not guess. The same code is in the
      // audit entry.
      if (err instanceof ApiError && err.code) {
        text = `${text} (${err.code})`;
      }
      const notice = { kind: 'error' as const, text };
      setActionNotice(notice);
      setUserNotice(account.uid, notice);
      // The confirm box stays open on failure: one-tap retry without
      // re-tapping delete (BUILD decision on SPEC-DELUSER-FIX2 §9 Q3).
    } finally {
      setBusyKey(null);
    }
  };

  const openEditRoom = (room: DeveloperRoomSummary) => {
    setEditingRoom(room);
    setEditName(room.name);
    setEditDescription(room.description ?? '');
    setEditCode(room.code);
    setEditError(null);
  };

  const handleSaveRoomSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingRoom || !data || isSavingEdit) return;

    const trimmedName = editName.trim();
    const trimmedDesc = editDescription.trim();
    const normalizedCode = normalizeRoomCode(editCode);

    if (!trimmedName || trimmedName.length > ROOM_CONSTRAINTS.nameMaxLength) {
      setEditError(
        `يجب أن يكون اسم الغرفة بين ${ROOM_CONSTRAINTS.nameMinLength} و${ROOM_CONSTRAINTS.nameMaxLength} حرفاً.`
      );
      return;
    }
    if (trimmedDesc.length > ROOM_CONSTRAINTS.descriptionMaxLength) {
      setEditError(
        `الوصف يجب ألا يتجاوز ${ROOM_CONSTRAINTS.descriptionMaxLength} حرفاً.`
      );
      return;
    }
    if (!normalizedCode || normalizedCode.length > ROOM_CONSTRAINTS.codeMaxLength) {
      setEditError(
        `رمز الدخول يجب أن يكون بين ${ROOM_CONSTRAINTS.codeMinLength} و${ROOM_CONSTRAINTS.codeMaxLength} حرفاً.`
      );
      return;
    }
    setIsSavingEdit(true);
    setEditError(null);
    setActionNotice(null);

    try {
      const result = await developerUpdateRoomSettings({
        room: editingRoom,
        name: trimmedName,
        description: trimmedDesc,
        code: normalizedCode,
        accounts: data.accounts,
        developer: developerProfile,
      });
      setEditingRoom(null);
      if (result.status === 'partial_failure') {
        const failureSummary = result.failures
          .map((f) =>
            f.remainingCount !== undefined
              ? `${f.scope} (متبقي ${f.remainingCount})`
              : f.scope
          )
          .join('، ');
        setActionNotice({
          kind: 'error',
          text: `تم حفظ إعدادات غرفة «${trimmedName}» وتسجيل الإجراء في السجل، لكن تعذرت مزامنة بعض سجلات الأعضاء (${failureSummary}).`,
        });
      } else {
        // The API path does not audit-log settings changes
        // (auditLogId null); only claim the log when one was written.
        setActionNotice({
          kind: 'success',
          text: result.auditLogId
            ? `تم حفظ تعديلات إعدادات غرفة «${trimmedName}» وتسجيل الإجراء في السجل.`
            : `تم حفظ تعديلات إعدادات غرفة «${trimmedName}».`,
        });
      }
      await loadDashboard();
    } catch (err) {
      setEditError(extractReadableError(err, 'تعذر حفظ تعديلات الغرفة.'));
    } finally {
      setIsSavingEdit(false);
    }
  };

  return (
    <main
      data-build={BUILD_VERSION}
      className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onBackRooms}
            className="inline-flex items-center gap-2 min-h-[42px] px-4 py-2 rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-medium transition-colors"
          >
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
            <span>غرف الدردشة</span>
          </button>

          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex items-center gap-2 min-h-[42px] px-4 py-2 rounded-xl border border-sky-400/20 bg-[#050d20] text-slate-300 hover:text-white hover:border-sky-400/45 text-sm font-medium transition-colors"
          >
            <span>الرئيسية</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => void loadDashboard()}
          disabled={isLoading || Boolean(busyKey)}
          className="inline-flex items-center gap-2 min-h-[42px] px-4 py-2 rounded-xl border border-amber-400/40 bg-amber-950/35 hover:border-amber-300 text-amber-100 hover:text-white text-sm font-semibold transition-colors disabled:opacity-60"
        >
          <RefreshCw
            className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>تحديث البيانات</span>
        </button>
      </div>

      {/* Header & General Statistics */}
      <section className="cyber-card rounded-2xl p-6 sm:p-8 relative overflow-hidden space-y-6">
        <div
          className="absolute top-0 inset-x-0 h-[1px] cyber-glow-line"
          aria-hidden="true"
        />

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-xs font-bold text-amber-300">
              <Terminal className="w-4 h-4" aria-hidden="true" />
              <span>لوحة خاصة بالمطور فقط</span>
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white">
              غرفة تحكم المطور
            </h1>
            <p className="text-sm text-slate-300">
              إدارة الغرف والرسائل والحسابات ومراقبة سجل إجراءات المطور — مسجّل
              باسم{' '}
              <span dir="ltr" className="font-mono-tabular text-sky-300">
                @{developerProfile.username}
              </span>
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="rounded-xl bg-[#050d20]/90 border border-sky-400/25 p-4 flex items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-xs text-slate-400 font-medium">عدد الغرف</p>
              <p className="font-display text-2xl sm:text-3xl font-extrabold text-white font-mono-tabular">
                {data ? data.stats.totalRooms : '—'}
              </p>
            </div>
            <div className="w-11 h-11 rounded-xl bg-[#081530] border border-sky-400/30 flex items-center justify-center shrink-0">
              <Shield className="w-5 h-5 text-[#00b4ff]" aria-hidden="true" />
            </div>
          </div>

          <div className="rounded-xl bg-[#050d20]/90 border border-sky-400/25 p-4 flex items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-xs text-slate-400 font-medium">عدد الحسابات</p>
              <p className="font-display text-2xl sm:text-3xl font-extrabold text-white font-mono-tabular">
                {data ? data.stats.totalAccounts : '—'}
              </p>
            </div>
            <div className="w-11 h-11 rounded-xl bg-[#081530] border border-sky-400/30 flex items-center justify-center shrink-0">
              <Users className="w-5 h-5 text-[#00b4ff]" aria-hidden="true" />
            </div>
          </div>

          <div className="rounded-xl bg-[#050d20]/90 border border-sky-400/25 p-4 flex items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-xs text-slate-400 font-medium">عدد الرسائل</p>
              <p className="font-display text-2xl sm:text-3xl font-extrabold text-white font-mono-tabular">
                {data ? data.stats.totalMessages : '—'}
              </p>
            </div>
            <div className="w-11 h-11 rounded-xl bg-[#081530] border border-sky-400/30 flex items-center justify-center shrink-0">
              <MessageSquare
                className="w-5 h-5 text-[#00b4ff]"
                aria-hidden="true"
              />
            </div>
          </div>
        </div>
      </section>

      {actionNotice && (
        <div
          role={actionNotice.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-xl p-4 border text-sm flex items-center justify-between gap-3 ${
            actionNotice.kind === 'error'
              ? 'bg-rose-950/50 border-rose-400/40 text-rose-100'
              : 'bg-emerald-950/50 border-emerald-400/40 text-emerald-100'
          }`}
        >
          <span>{actionNotice.text}</span>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            aria-label="إغلاق التنبيه"
            className="p-1 text-current opacity-80 hover:opacity-100"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="rounded-xl p-4 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
        >
          {loadError}
        </div>
      )}

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="أقسام غرفة تحكم المطور"
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 p-1.5 rounded-2xl bg-[#050d20] border border-sky-400/20"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'rooms'}
          onClick={() => setActiveTab('rooms')}
          className={`min-h-[44px] px-3 py-2 rounded-xl font-display font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors ${
            activeTab === 'rooms'
              ? 'bg-[#00b4ff] text-[#030712]'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <Shield className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>الغرف</span>
          {data && (
            <span className="font-mono-tabular text-xs opacity-80">
              ({data.rooms.length})
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'accounts'}
          onClick={() => setActiveTab('accounts')}
          className={`min-h-[44px] px-3 py-2 rounded-xl font-display font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors ${
            activeTab === 'accounts'
              ? 'bg-[#00b4ff] text-[#030712]'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <Users className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>الحسابات</span>
          {data && (
            <span className="font-mono-tabular text-xs opacity-80">
              ({data.accounts.length})
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'reports'}
          onClick={() => setActiveTab('reports')}
          className={`min-h-[44px] px-3 py-2 rounded-xl font-display font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors ${
            activeTab === 'reports'
              ? 'bg-[#00b4ff] text-[#030712]'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <Flag className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>البلاغات</span>
          {reportsData && reportsData.total > 0 && (
            <span
              aria-label={`${reportsData.total} بلاغ`}
              className="min-w-[20px] px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[11px] font-bold font-mono-tabular leading-none"
            >
              {reportsData.total}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'logs'}
          onClick={() => setActiveTab('logs')}
          className={`min-h-[44px] px-3 py-2 rounded-xl font-display font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors ${
            activeTab === 'logs'
              ? 'bg-[#00b4ff] text-[#030712]'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <ClipboardList className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>سجل المطور</span>
          {data && (
            <span className="font-mono-tabular text-xs opacity-80">
              ({data.logs.length})
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'bot-tokens'}
          onClick={() => setActiveTab('bot-tokens')}
          className={`min-h-[44px] px-3 py-2 rounded-xl font-display font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors ${
            activeTab === 'bot-tokens'
              ? 'bg-[#00b4ff] text-[#030712]'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <KeyRound className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>مفاتيح الوكلاء</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'message-limit'}
          onClick={() => setActiveTab('message-limit')}
          className={`min-h-[44px] px-3 py-2 rounded-xl font-display font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors ${
            activeTab === 'message-limit'
              ? 'bg-[#00b4ff] text-[#030712]'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <MessageSquare className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>ميزانية الغرفة</span>
        </button>
      </div>

      {/* N5 (fix round D1-1.0.2): the dashboard `truncated` flag used
          to be computed but never shown — a partial list was silent.
          The banner only ever appears past 6,000 rows per section
          (20 pages × 300), far above real scale. */}
      {data?.truncated && (
        <div
          role="status"
          className="rounded-xl p-4 bg-amber-950/50 border border-amber-400/40 text-amber-100 text-sm"
        >
          القائمة المعروضة جزئية — توقّف التحميل عند الحد الأقصى (20 صفحة
          لكل قسم)، وقد توجد غرف أو حسابات أو إجراءات أخرى غير ظاهرة هنا.
        </div>
      )}

      {isLoading && !data ? (
        <section className="cyber-card rounded-2xl p-8 text-center text-slate-300">
          جاري تحميل بيانات الغرف والحسابات والسجل...
        </section>
      ) : (
        <>
          {/* ROOMS TAB */}
          {activeTab === 'rooms' && data && (
            <section className="cyber-card rounded-2xl p-5 sm:p-7 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-sky-400/15">
                <h2 className="font-display text-xl font-bold text-white">
                  قائمة كل الغرف
                </h2>

                <div className="relative w-full sm:w-80">
                  <Search
                    className="w-4 h-4 text-sky-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <label htmlFor="dev-room-search" className="sr-only">
                    ابحث في الغرف
                  </label>
                  <input
                    id="dev-room-search"
                    type="search"
                    value={roomSearch}
                    onChange={(e) => setRoomSearch(e.target.value)}
                    placeholder="بحث باسم الغرفة أو المنشئ..."
                    className="w-full min-h-[44px] pr-10 pl-9 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm focus:border-[#00b4ff] focus:outline-none"
                  />
                  {roomSearch && (
                    <button
                      type="button"
                      onClick={() => setRoomSearch('')}
                      aria-label="مسح البحث"
                      className="absolute left-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              {filteredRooms.length === 0 ? (
                <p className="text-sm text-slate-400 text-center py-6">
                  {roomSearch.trim()
                    ? 'لا توجد غرف تطابق عبارة البحث.'
                    : 'لا توجد غرف منشأة في المنصة بعد.'}
                </p>
              ) : (
                <ul className="space-y-4">
                  {filteredRooms.map((room) => {
                    const isDeleting = busyKey === `room:${room.roomId}`;
                    const isConfirming = confirmDeleteRoomId === room.roomId;

                    return (
                      <li
                        key={room.roomId}
                        className="rounded-xl bg-[#050d20]/90 border border-sky-400/25 p-4 sm:p-5 space-y-4"
                      >
                        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-display text-lg font-bold text-white">
                                {room.name}
                              </h3>
                              <span
                                dir="ltr"
                                className="px-2 py-0.5 rounded-lg bg-[#081530] border border-sky-400/25 text-xs font-mono-tabular text-sky-300"
                              >
                                الرمز: {room.code}
                              </span>
                            </div>

                            {room.description && (
                              <p className="text-sm text-slate-300">
                                {room.description}
                              </p>
                            )}

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs sm:text-sm text-slate-300">
                              <span>
                                المنشئ:{' '}
                                <strong className="text-white">
                                  {room.creatorName}
                                </strong>
                                {room.creatorUsername && (
                                  <span
                                    dir="ltr"
                                    className="mr-1.5 font-mono-tabular text-sky-300"
                                  >
                                    (@{room.creatorUsername})
                                  </span>
                                )}
                              </span>
                              <span className="text-slate-500">·</span>
                              <span className="font-mono-tabular">
                                الأعضاء:{' '}
                                <strong className="text-emerald-300">
                                  {room.memberCount}
                                </strong>
                              </span>
                              <span className="text-slate-500">·</span>
                              <span className="font-mono-tabular">
                                الرسائل:{' '}
                                <strong className="text-sky-300">
                                  {room.messageCount}
                                </strong>
                              </span>
                              <span className="text-slate-500">·</span>
                              <span className="text-xs text-slate-400">
                                أُنشئت: {formatDateTime(room.createdAt)}
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => void openRoomMessages(room)}
                              disabled={Boolean(busyKey)}
                              className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-sky-400/35 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                            >
                              <MessageSquare
                                className="w-4 h-4 text-[#00b4ff]"
                                aria-hidden="true"
                              />
                              <span>الرسائل ({room.messageCount})</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => openEditRoom(room)}
                              disabled={Boolean(busyKey)}
                              className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-sky-400/35 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                            >
                              <Settings
                                className="w-4 h-4 text-[#00b4ff]"
                                aria-hidden="true"
                              />
                              <span>تعديل الإعدادات</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                setConfirmDeleteRoomId(
                                  isConfirming ? null : room.roomId
                                )
                              }
                              disabled={Boolean(busyKey)}
                              className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-rose-400/40 bg-rose-950/35 hover:bg-rose-900/60 text-rose-200 hover:text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                            >
                              <Trash2 className="w-4 h-4" aria-hidden="true" />
                              <span>حذف الغرفة</span>
                            </button>
                          </div>
                        </div>

                        {isConfirming && (
                          <div className="rounded-xl p-3.5 bg-rose-950/50 border border-rose-400/40 flex flex-wrap items-center justify-between gap-3 text-sm">
                            <p className="text-rose-100">
                              سيتم حذف الغرفة «{room.name}» وجميع رسائلها
                              وأعضائها نهائياً. هل تريد المتابعة؟
                            </p>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void handleDeleteRoom(room)}
                                disabled={isDeleting}
                                className="min-h-[38px] px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs sm:text-sm disabled:opacity-60"
                              >
                                {isDeleting ? 'جاري الحذف...' : 'تأكيد الحذف'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteRoomId(null)}
                                disabled={isDeleting}
                                className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-500/40 text-slate-200 hover:text-white text-xs sm:text-sm"
                              >
                                إلغاء
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          {/* ACCOUNTS TAB */}
          {activeTab === 'accounts' && data && (
            <section className="cyber-card rounded-2xl p-5 sm:p-7 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-sky-400/15">
                <h2 className="font-display text-xl font-bold text-white">
                  قائمة كل الحسابات
                </h2>

                <div className="relative w-full sm:w-80">
                  <Search
                    className="w-4 h-4 text-sky-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <label htmlFor="dev-account-search" className="sr-only">
                    ابحث في الحسابات
                  </label>
                  <input
                    id="dev-account-search"
                    type="search"
                    value={accountSearch}
                    onChange={(e) => setAccountSearch(e.target.value)}
                    placeholder="بحث بالمعرف أو الاسم أو الغرفة..."
                    className="w-full min-h-[44px] pr-10 pl-9 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm focus:border-[#00b4ff] focus:outline-none"
                  />
                  {accountSearch && (
                    <button
                      type="button"
                      onClick={() => setAccountSearch('')}
                      aria-label="مسح البحث"
                      className="absolute left-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              {filteredAccounts.length === 0 ? (
                <p className="text-sm text-slate-400 text-center py-6">
                  لا توجد حسابات مطابقة.
                </p>
              ) : (
                <ul className="space-y-4">
                  {filteredAccounts.map((acc) => {
                    const isBusy = busyKey === `user:${acc.uid}`;
                    const isSuspended = acc.status === 'suspended';
                    const isConfirmingDeleteUser =
                      confirmDeleteUserId === acc.uid;

                    return (
                      <li
                        key={acc.uid}
                        className="rounded-xl bg-[#050d20]/90 border border-sky-400/25 p-4 sm:p-5 space-y-3"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-display text-base sm:text-lg font-bold text-white">
                                {acc.displayName || acc.username}
                              </h3>
                              <span
                                dir="ltr"
                                className="text-xs sm:text-sm font-mono-tabular text-sky-300"
                              >
                                @{acc.username}
                              </span>

                              {acc.isDeveloper && (
                                <span className="px-2 py-0.5 rounded-lg bg-amber-500/20 border border-amber-400/40 text-amber-200 text-xs font-bold">
                                  المطور
                                </span>
                              )}

                              <span
                                className={`px-2 py-0.5 rounded-lg border text-xs font-semibold ${
                                  isSuspended
                                    ? 'bg-rose-950/60 border-rose-400/40 text-rose-200'
                                    : 'bg-emerald-950/50 border-emerald-400/35 text-emerald-200'
                                }`}
                              >
                                {isSuspended ? 'موقوف' : 'نشط'}
                              </span>
                            </div>

                            <p className="text-xs text-slate-400">
                              تاريخ الإنشاء: {formatDateTime(acc.createdAt)}
                            </p>

                            <div className="space-y-1.5 pt-1">
                              <p className="text-xs font-semibold text-slate-300">
                                الغرف التي فيها ({acc.roomsTotal}):
                              </p>
                              {acc.rooms.length === 0 ? (
                                <p className="text-xs text-slate-500">
                                  لا ينتمي إلى أي غرفة حالياً.
                                </p>
                              ) : (
                                <div className="flex flex-wrap gap-2">
                                  {acc.rooms.map((r) => (
                                    <span
                                      key={r.roomId}
                                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#081530] border border-sky-400/20 text-xs text-slate-200"
                                    >
                                      <span className="font-semibold text-white">
                                        {r.roomName}
                                      </span>
                                      <span className="text-slate-500">·</span>
                                      <span className="text-sky-300">
                                        {formatRoleBadge(r.role)}
                                      </span>
                                    </span>
                                  ))}
                                  {acc.roomsTotal > acc.rooms.length && (
                                    <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-[#081530] border border-sky-400/20 text-xs text-slate-300">
                                      +{acc.roomsTotal - acc.rooms.length} غرف
                                      أخرى
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>

                          {!acc.isDeveloper &&
                            acc.uid !== developerProfile.uid && (
                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleToggleAccountStatus(acc)
                                  }
                                  disabled={Boolean(busyKey)}
                                  className={`min-h-[42px] px-4 py-2 rounded-xl border text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors shrink-0 disabled:opacity-60 ${
                                    isSuspended
                                      ? 'border-emerald-400/45 bg-emerald-950/45 hover:bg-emerald-900/65 text-emerald-100'
                                      : 'border-rose-400/45 bg-rose-950/40 hover:bg-rose-900/65 text-rose-100'
                                  }`}
                                >
                                  {isSuspended ? (
                                    <>
                                      <CheckCircle2
                                        className="w-4 h-4"
                                        aria-hidden="true"
                                      />
                                      <span>
                                        {isBusy
                                          ? 'جاري التفعيل...'
                                          : 'إعادة تفعيل الحساب'}
                                      </span>
                                    </>
                                  ) : (
                                    <>
                                      <Ban
                                        className="w-4 h-4"
                                        aria-hidden="true"
                                      />
                                      <span>
                                        {isBusy
                                          ? 'جاري الإيقاف...'
                                          : 'إيقاف الحساب'}
                                      </span>
                                    </>
                                  )}
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmDeleteUserId(
                                      isConfirmingDeleteUser ? null : acc.uid
                                    )
                                  }
                                  disabled={Boolean(busyKey)}
                                  className="min-h-[42px] px-4 py-2 rounded-xl border border-rose-400/40 bg-rose-950/35 hover:bg-rose-900/60 text-rose-200 hover:text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors shrink-0 disabled:opacity-60"
                                >
                                  <Trash2
                                    className="w-4 h-4"
                                    aria-hidden="true"
                                  />
                                  <span>
                                    {isConfirmingDeleteUser
                                      ? 'إلغاء'
                                      : 'حذف الحساب'}
                                  </span>
                                </button>
                              </div>
                            )}
                        </div>

                        {isConfirmingDeleteUser && (
                          <div
                            ref={confirmDeleteUserRef}
                            className="rounded-xl p-3.5 bg-rose-950/50 border border-rose-400/40 flex flex-wrap items-center justify-between gap-3 text-sm"
                          >
                            <div className="space-y-1">
                              <p className="font-bold text-rose-100">
                                تأكيد الحذف النهائي
                              </p>
                              <p className="text-rose-100">
                                سيتم حذف حساب «
                                {acc.displayName || acc.username}» (@
                                {acc.username}) نهائياً — حساب الدخول، واسم
                                المستخدم، وعضويات الغرف، ورسائله، والرموز،
                                وخطافات الويب.
                                {acc.roomsTotal > 0
                                  ? ` وهو عضو في ${acc.roomsTotal} غرفة.`
                                  : ''}{' '}
                                لا يمكن التراجع عن هذا الإجراء. هل تريد
                                المتابعة؟
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void handleDeleteUser(acc)}
                                disabled={Boolean(busyKey)}
                                className="min-h-[38px] px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs sm:text-sm disabled:opacity-60"
                              >
                                {isBusy ? 'جاري الحذف...' : 'تأكيد الحذف'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteUserId(null)}
                                disabled={isBusy}
                                className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-500/40 text-slate-200 hover:text-white text-xs sm:text-sm"
                              >
                                إلغاء
                              </button>
                            </div>
                          </div>
                        )}

                        {/* SPEC-DELUSER-FIX2 R3 — the result notice
                            renders INLINE inside this account card (the
                            page-level banner stays as a secondary copy
                            only), so it is visible where the user
                            tapped, on a phone, without scrolling up. */}
                        {userNotices[acc.uid] && (
                          <div
                            ref={(el) => {
                              userNoticeRefs.current[acc.uid] = el;
                            }}
                            data-user-notice={acc.uid}
                            role={
                              userNotices[acc.uid].kind === 'error'
                                ? 'alert'
                                : 'status'
                            }
                            className={`rounded-xl p-3.5 border text-sm flex items-center justify-between gap-3 ${
                              userNotices[acc.uid].kind === 'error'
                                ? 'bg-rose-950/50 border-rose-400/40 text-rose-100'
                                : 'bg-emerald-950/50 border-emerald-400/40 text-emerald-100'
                            }`}
                          >
                            <span>{userNotices[acc.uid].text}</span>
                            <button
                              type="button"
                              onClick={() => setUserNotice(acc.uid, null)}
                              aria-label="إغلاق التنبيه"
                              className="p-1 text-current opacity-80 hover:opacity-100 shrink-0"
                            >
                              <X className="w-4 h-4" aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          {/* AUDIT LOG TAB */}
          {activeTab === 'logs' && data && (
            <section className="cyber-card rounded-2xl p-5 sm:p-7 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-sky-400/15">
                <h2 className="font-display text-xl font-bold text-white">
                  سجل إجراءات المطور
                </h2>
                <span className="text-xs text-slate-400 font-mono-tabular">
                  {data.logs.length} إجراء مسجّل
                </span>
              </div>

              {data.logs.length === 0 ? (
                <p className="text-sm text-slate-400 text-center py-6">
                  لم يُسجّل أي إجراء في سجل المطور حتى الآن.
                </p>
              ) : (
                <ul className="space-y-3">
                  {data.logs.map((entry) => (
                    <li
                      key={entry.id}
                      className="rounded-xl bg-[#050d20]/90 border border-sky-400/20 p-4 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`px-2.5 py-0.5 rounded-lg border text-xs font-bold ${getActionBadgeClasses(
                              entry.action
                            )}`}
                          >
                            {formatDeveloperActionLabel(entry.action)}
                          </span>
                          <span className="font-display font-bold text-sm text-white">
                            {entry.targetLabel}
                          </span>
                        </div>

                        <span className="text-xs text-slate-400 font-mono-tabular">
                          {formatDateTime(entry.ts)}
                        </span>
                      </div>

                      {entry.details && (
                        <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                          {entry.details}
                        </p>
                      )}

                      <p className="text-[11px] text-slate-500">
                        بواسطة:{' '}
                        <span dir="ltr" className="font-mono-tabular">
                          @{entry.developerUsername}
                        </span>
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* REPORTS TAB */}
          {activeTab === 'reports' && (
            <section className="cyber-card rounded-2xl p-5 sm:p-7 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-sky-400/15">
                <h2 className="font-display text-xl font-bold text-white">
                  بلاغات الغرف
                </h2>
                <span className="text-xs text-slate-400 font-mono-tabular">
                  {reportsData ? `${reportsData.total} بلاغ` : '—'}
                </span>
              </div>

              {reportsError ? (
                <p role="alert" className="text-sm text-rose-200 text-center py-6">
                  {reportsError}
                </p>
              ) : !reportsData ? (
                <p className="text-sm text-slate-400 text-center py-6">
                  جاري تحميل البلاغات...
                </p>
              ) : reportsData.reports.length === 0 ? (
                <p className="text-sm text-slate-400 text-center py-6">
                  لا توجد بلاغات حتى الآن.
                </p>
              ) : (
                <ul className="space-y-3">
                  {reportsData.reports.map((report) => (
                    <li
                      key={report.id}
                      className="rounded-xl bg-[#050d20]/90 border border-sky-400/20 p-4 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2.5 py-0.5 rounded-lg border text-xs font-bold bg-rose-950/60 border-rose-400/40 text-rose-200">
                            {formatReportReasonLabel(report.reason)}
                          </span>
                          <span className="font-display font-bold text-sm text-white">
                            {report.roomName}
                          </span>
                        </div>
                        <span className="text-xs text-slate-400 font-mono-tabular">
                          {formatDateTime(report.createdAt)}
                        </span>
                      </div>

                      {report.message && (
                        <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                          <span className="text-slate-400">
                            الرسالة المُبلَّغ عنها
                            {report.message.senderName
                              ? ` من ${report.message.senderName}`
                              : ''}
                            :{' '}
                          </span>
                          {report.message.text || '(بدون نص)'}
                        </p>
                      )}

                      {report.details && (
                        <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                          ملاحظة المُبلِّغ: {report.details}
                        </p>
                      )}

                      <p className="text-[11px] text-slate-500">
                        أبلغ بواسطة: {report.reporterName || 'عضو'}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* BOT TOKENS TAB */}
          {activeTab === 'bot-tokens' && data && (
            <section className="cyber-card rounded-2xl p-5 sm:p-7 space-y-5">
              <DevBotTokensPanel accounts={data.accounts} />
            </section>
          )}

          {/* MESSAGE LIMIT TAB */}
          {activeTab === 'message-limit' && data && (
            <section className="cyber-card rounded-2xl p-5 sm:p-7 space-y-5">
              <div className="space-y-1">
                <h2 className="font-display text-xl font-bold text-white">
                  ميزانية الغرفة اليومية
                </h2>
                <p className="text-sm text-slate-400">
                  مجموع رسائل كل غرفة في اليوم، يوزّعه منشئها على أعضائه. الحسابات المستثناة تتجاوز الميزانية.
                  فاصل الثانيتين وحد 20 رسالة في الدقيقة يبقيان على الجميع.
                </p>
              </div>
              {limitError && (
                <p role="alert" className="text-sm text-rose-300">
                  {limitError}
                </p>
              )}
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="dev-daily-limit"
                    className="text-xs font-semibold text-slate-300"
                  >
                    رسالة للغرفة في اليوم
                  </label>
                  <input
                    id="dev-daily-limit"
                    type="number"
                    min={1}
                    max={100000}
                    value={limitInput}
                    onChange={(e) => setLimitInput(e.target.value)}
                    className="w-40 min-h-[44px] px-3 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm focus:border-[#00b4ff] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void handleSaveMessageLimit()}
                  disabled={isSavingLimit}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#00b4ff] text-[#030712] font-display font-bold text-sm inline-flex items-center gap-2 disabled:opacity-60"
                >
                  <Save className="w-4 h-4" aria-hidden="true" />
                  {isSavingLimit ? 'جاري الحفظ...' : 'حفظ'}
                </button>
              </div>
              <div className="space-y-2">
                <h3 className="font-display text-base font-bold text-white">
                  الغرف ({budgetRooms.length})
                </h3>
                <p className="text-xs text-slate-500">
                  ميزانية خاصة لكل غرفة، أو اتركها فارغة لتأخذ الميزانية العامة ({limitInput || '2000'}). الاستخدام محسوب من بداية اليوم.
                </p>
                {budgetRooms.length === 0 ? (
                  <p className="text-sm text-slate-400">لا غرف بعد.</p>
                ) : (
                  <ul className="space-y-2">
                    {budgetRooms.map((room) => (
                      <li
                        key={room.roomId}
                        className="flex flex-wrap items-center gap-3 min-h-[44px] px-3 py-2 rounded-xl bg-[#050d20]/90 border border-sky-400/25"
                      >
                        <span className="font-bold text-white text-sm flex-1 min-w-[120px]">
                          {room.name}
                        </span>
                        <span className="text-xs text-slate-400">
                          اليوم: {room.usedToday} / {room.effectiveBudget} رسالة
                          {room.dailyBudget === null ? ' (عامة)' : ' (خاصة)'}
                        </span>
                        <label className="sr-only" htmlFor={`room-budget-${room.roomId}`}>
                          ميزانية غرفة {room.name}
                        </label>
                        <input
                          id={`room-budget-${room.roomId}`}
                          type="number"
                          min={1}
                          max={100000}
                          placeholder={limitInput || '2000'}
                          value={roomBudgetInputs[room.roomId] ?? ''}
                          onChange={(e) =>
                            setRoomBudgetInputs((prev) => ({
                              ...prev,
                              [room.roomId]: e.target.value,
                            }))
                          }
                          className="w-28 min-h-[44px] px-3 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm focus:border-[#00b4ff] focus:outline-none"
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="space-y-2">
                <h3 className="font-display text-base font-bold text-white">
                  الحسابات المستثناة ({exemptUids.length})
                </h3>
                <ul className="space-y-2">
                  {data.accounts.map((acc) => {
                    const checked = exemptUids.includes(acc.uid);
                    return (
                      <li key={acc.uid}>
                        <label className="flex items-center gap-3 min-h-[44px] px-3 py-2 rounded-xl bg-[#050d20]/90 border border-sky-400/25 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setExemptUids((prev) =>
                                e.target.checked
                                  ? [...new Set([...prev, acc.uid])]
                                  : prev.filter((u) => u !== acc.uid)
                              )
                            }
                            className="w-5 h-5 shrink-0"
                          />
                          <span className="font-bold text-white text-sm">
                            {acc.displayName || acc.username}
                          </span>
                          <span
                            dir="ltr"
                            className="text-xs font-mono-tabular text-sky-300"
                          >
                            @{acc.username}
                          </span>
                          {checked && (
                            <span className="text-xs font-bold text-emerald-300">
                              مستثنى
                            </span>
                          )}
                        </label>
                      </li>
                    );
                  })}
                </ul>
                <p className="text-xs text-slate-500">
                  علّم الحسابات وعدّل ميزانيات الغرف ثم اضغط «حفظ» لتطبيق الكل معاً.
                </p>
              </div>
            </section>
          )}
        </>
      )}

      {/* ROOM MESSAGES DRAWER/MODAL */}
      {messagesRoom && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="dev-messages-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="cyber-card rounded-2xl w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-sky-400/20 flex items-center justify-between gap-3">
              <div>
                <h2
                  id="dev-messages-title"
                  className="font-display text-lg font-bold text-white"
                >
                  رسائل غرفة «{messagesRoom.name}»
                </h2>
                <p className="text-xs text-slate-400">
                  يمكنك معاينة جميع الرسائل وحذف أي رسالة مخالفة.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMessagesRoom(null)}
                aria-label="إغلاق نافذة الرسائل"
                className="w-9 h-9 rounded-xl border border-sky-400/30 bg-[#081530] text-slate-300 hover:text-white flex items-center justify-center"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1 space-y-3">
              {messagesError && (
                <div
                  role="alert"
                  className="rounded-xl p-3 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
                >
                  {messagesError}
                </div>
              )}

              {messagesLoading ? (
                <p className="text-center text-sm text-slate-300 py-8">
                  جاري تحميل الرسائل...
                </p>
              ) : roomMessages.length === 0 ? (
                <p className="text-center text-sm text-slate-400 py-8">
                  لا توجد رسائل في هذه الغرفة.
                </p>
              ) : (
                <ul className="space-y-3">
                  {roomMessages.map((msg) => {
                    const isConfirmingMsg = confirmDeleteMsgId === msg.id;
                    const isDeletingMsg = busyKey === `msg:${msg.id}`;

                    return (
                      <li
                        key={msg.id}
                        className="rounded-xl bg-[#050d20]/90 border border-sky-400/20 p-4 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-display font-bold text-sm text-sky-300">
                              {msg.senderName}
                            </span>
                            <span className="text-slate-400 font-mono-tabular">
                              {formatDateTime(msg.ts)}
                            </span>
                          </div>

                          {!isConfirmingMsg ? (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteMsgId(msg.id)}
                              disabled={Boolean(busyKey)}
                              className="min-h-[34px] px-3 py-1 rounded-lg border border-rose-400/40 bg-rose-950/35 hover:bg-rose-900/60 text-rose-200 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>حذف</span>
                            </button>
                          ) : (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void handleDeleteMessage(msg)}
                                disabled={isDeletingMsg}
                                className="min-h-[32px] px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold disabled:opacity-60"
                              >
                                {isDeletingMsg ? 'جاري الحذف...' : 'تأكيد الحذف'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteMsgId(null)}
                                disabled={isDeletingMsg}
                                className="min-h-[32px] px-2.5 py-1 rounded-lg border border-slate-500/40 text-slate-300 text-xs"
                              >
                                إلغاء
                              </button>
                            </div>
                          )}
                        </div>

                        <RoomMessageMedia
                          mediaType={msg.mediaType}
                          mediaUrl={msg.mediaUrl}
                          mediaThumbUrl={msg.mediaThumbUrl}
                          mediaDurationSec={msg.mediaDurationSec}
                          caption={msg.text}
                        />
                        {msg.text && (
                          <p className="text-sm text-slate-100 whitespace-pre-wrap break-words leading-relaxed">
                            {msg.text}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {/* EDIT ROOM SETTINGS MODAL */}
      {editingRoom && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="dev-edit-room-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="cyber-card rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-sky-400/20 flex items-center justify-between gap-3">
              <div>
                <h2
                  id="dev-edit-room-title"
                  className="font-display text-lg font-bold text-white"
                >
                  تعديل إعدادات غرفة «{editingRoom.name}»
                </h2>
                <p className="text-xs text-slate-400">
                  تُطبَّق التعديلات مباشرة وتُسجّل في سجل إجراءات المطور.
                </p>
              </div>
              <button
                type="button"
                onClick={() => !isSavingEdit && setEditingRoom(null)}
                aria-label="إغلاق تعديل الإعدادات"
                className="w-9 h-9 rounded-xl border border-sky-400/30 bg-[#081530] text-slate-300 hover:text-white flex items-center justify-center"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={handleSaveRoomSettings}
              className="p-5 overflow-y-auto space-y-5"
              noValidate
            >
              <div className="space-y-1.5">
                <label
                  htmlFor="dev-edit-room-name"
                  className="block text-sm font-semibold text-slate-100"
                >
                  اسم الغرفة <span className="text-[#00b4ff]">*</span>
                </label>
                <input
                  id="dev-edit-room-name"
                  type="text"
                  value={editName}
                  onChange={(e) => {
                    setEditName(e.target.value);
                    if (editError) setEditError(null);
                  }}
                  maxLength={ROOM_CONSTRAINTS.nameMaxLength}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm focus:border-[#00b4ff] focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="dev-edit-room-desc"
                  className="block text-sm font-semibold text-slate-100"
                >
                  الوصف
                </label>
                <textarea
                  id="dev-edit-room-desc"
                  rows={2}
                  value={editDescription}
                  onChange={(e) => {
                    setEditDescription(e.target.value);
                    if (editError) setEditError(null);
                  }}
                  maxLength={ROOM_CONSTRAINTS.descriptionMaxLength}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm focus:border-[#00b4ff] focus:outline-none resize-y"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="dev-edit-room-code"
                  className="block text-sm font-semibold text-slate-100"
                >
                  رمز الدخول <span className="text-[#00b4ff]">*</span>
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <KeyRound
                      className="w-4 h-4 text-sky-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      id="dev-edit-room-code"
                      type="text"
                      dir="ltr"
                      value={editCode}
                      onChange={(e) => {
                        setEditCode(e.target.value);
                        if (editError) setEditError(null);
                      }}
                      maxLength={ROOM_CONSTRAINTS.codeMaxLength}
                      className="w-full min-h-[44px] pr-9 pl-3 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white font-mono-tabular text-sm text-left focus:border-[#00b4ff] focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditCode(generateRoomCode(8))}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-200 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5"
                  >
                    <Sparkles className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
                    <span>توليد رمز</span>
                  </button>
                </div>
              </div>

              {editError && (
                <div
                  role="alert"
                  className="rounded-xl p-3 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
                >
                  {editError}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="submit"
                  disabled={isSavingEdit}
                  className="cyber-btn-primary flex-1 min-h-[46px] px-5 py-2.5 rounded-xl font-display font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <Save className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {isSavingEdit ? 'جاري الحفظ...' : 'حفظ التعديلات'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setEditingRoom(null)}
                  disabled={isSavingEdit}
                  className="min-h-[46px] px-4 py-2.5 rounded-xl border border-sky-400/30 bg-[#081530] text-sky-200 hover:text-white text-sm font-semibold"
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* SPEC-DELUSER-FIX2 R5 — build stamp: a live check can prove
          which bundle a phone is running. */}
      <p
        className="text-center text-[11px] text-slate-500 font-mono-tabular"
        dir="ltr"
      >
        build {BUILD_VERSION}
        {BUILD_TIME ? ` · ${BUILD_TIME}` : ''}
      </p>
    </main>
  );
}
