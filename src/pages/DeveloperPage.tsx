import {
  ArrowRight,
  Ban,
  CheckCircle2,
  ClipboardList,
  KeyRound,
  MessageSquare,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { RoomMessageMedia } from '../components/RoomMessageMedia';
import {
  isDeveloperSession,
  type AuthSessionState,
  type UserRoomRole,
} from '../services/auth';
import {
  developerDeleteMessage,
  developerDeleteRoom,
  developerSetAccountStatus,
  developerUpdateRoomSettings,
  fetchDeveloperDashboardData,
  fetchDeveloperRoomMessages,
  filterDeveloperAccounts,
  filterDeveloperRooms,
  formatDeveloperActionLabel,
  type DeveloperDashboardData,
  type DeveloperLogAction,
  type DeveloperRoomSummary,
  type DeveloperUserSummary,
} from '../services/developer';
import {
  DEFAULT_ROOM_RANKS,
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

type DeveloperTab = 'rooms' | 'accounts' | 'logs';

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
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const [roomSearch, setRoomSearch] = useState('');
  const [accountSearch, setAccountSearch] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Confirm delete room inline state
  const [confirmDeleteRoomId, setConfirmDeleteRoomId] = useState<string | null>(
    null
  );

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
  const [editRanks, setEditRanks] = useState<string[]>([...DEFAULT_ROOM_RANKS]);
  const [editNewRank, setEditNewRank] = useState('');
  const [editAllowedMembers, setEditAllowedMembers] = useState<
    Array<{ id?: string; name: string; rank: string }>
  >([]);
  const [editMemberName, setEditMemberName] = useState('');
  const [editMemberRank, setEditMemberRank] = useState<string>(
    DEFAULT_ROOM_RANKS[DEFAULT_ROOM_RANKS.length - 1]
  );
  const [editError, setEditError] = useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const loadDashboard = useCallback(async () => {
    if (!isAuthorizedDeveloper) return;
    setIsLoading(true);
    setLoadError(null);
    try {
      const next = await fetchDeveloperDashboardData();
      setData(next);
    } catch (err) {
      setLoadError(
        extractReadableError(
          err,
          'تعذر تحميل بيانات غرفة تحكم المطور. تحقق من الصلاحيات والاتصال.'
        )
      );
    } finally {
      setIsLoading(false);
    }
  }, [isAuthorizedDeveloper]);

  useEffect(() => {
    if (!isAuthorizedDeveloper) return;
    void loadDashboard();
  }, [isAuthorizedDeveloper, loadDashboard]);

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

  const openEditRoom = (room: DeveloperRoomSummary) => {
    const resolvedRanks =
      room.ranks.length > 0 ? [...room.ranks] : [...DEFAULT_ROOM_RANKS];
    setEditingRoom(room);
    setEditName(room.name);
    setEditDescription(room.description ?? '');
    setEditCode(room.code);
    setEditRanks(resolvedRanks);
    setEditNewRank('');
    setEditAllowedMembers(
      room.allowedMembers.map((m) => ({
        id: m.id,
        name: m.name,
        rank: resolvedRanks.includes(m.rank)
          ? m.rank
          : resolvedRanks[resolvedRanks.length - 1],
      }))
    );
    setEditMemberName('');
    setEditMemberRank(resolvedRanks[resolvedRanks.length - 1]);
    setEditError(null);
  };

  const handleAddEditRank = () => {
    const trimmed = editNewRank.trim();
    if (!trimmed) return;
    if (trimmed.length > ROOM_CONSTRAINTS.rankMaxLength) {
      setEditError(
        `اسم الرتبة يجب ألا يتجاوز ${ROOM_CONSTRAINTS.rankMaxLength} حرفاً.`
      );
      return;
    }
    if (editRanks.length >= ROOM_CONSTRAINTS.ranksMaxCount) {
      setEditError(
        `الحد الأقصى للرتب هو ${ROOM_CONSTRAINTS.ranksMaxCount} رتبة.`
      );
      return;
    }
    if (editRanks.some((r) => r.toLowerCase() === trimmed.toLowerCase())) {
      setEditError('هذه الرتبة مضافة بالفعل.');
      return;
    }
    setEditRanks((prev) => [...prev, trimmed]);
    setEditNewRank('');
    setEditError(null);
  };

  const handleRemoveEditRank = (rankToRemove: string) => {
    if (editRanks.length <= 1) {
      setEditError('يجب الإبقاء على رتبة واحدة على الأقل.');
      return;
    }
    const nextRanks = editRanks.filter((r) => r !== rankToRemove);
    const fallback = nextRanks[nextRanks.length - 1];
    setEditRanks(nextRanks);
    if (editMemberRank === rankToRemove) {
      setEditMemberRank(fallback);
    }
    setEditAllowedMembers((prev) =>
      prev.map((m) =>
        m.rank === rankToRemove ? { ...m, rank: fallback } : m
      )
    );
    setEditError(null);
  };

  const handleAddEditAllowedMember = () => {
    const trimmed = editMemberName.trim();
    if (!trimmed) return;
    if (trimmed.length > MESSAGE_CONSTRAINTS.senderNameMaxLength) {
      setEditError(
        `اسم العضو يجب ألا يتجاوز ${MESSAGE_CONSTRAINTS.senderNameMaxLength} حرفاً.`
      );
      return;
    }
    if (
      editAllowedMembers.some(
        (m) => m.name.toLowerCase() === trimmed.toLowerCase()
      )
    ) {
      setEditError('هذا العضو مضاف بالفعل في القائمة.');
      return;
    }
    const resolvedRank = editRanks.includes(editMemberRank)
      ? editMemberRank
      : editRanks[editRanks.length - 1];
    setEditAllowedMembers((prev) => [
      ...prev,
      { name: trimmed, rank: resolvedRank },
    ]);
    setEditMemberName('');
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
    if (editRanks.length < ROOM_CONSTRAINTS.ranksMinCount) {
      setEditError('يجب أن تحتوي الغرفة على رتبة واحدة على الأقل.');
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
        ranks: editRanks,
        allowedMembers: editAllowedMembers,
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
        setActionNotice({
          kind: 'success',
          text: `تم حفظ تعديلات إعدادات غرفة «${trimmedName}» وتسجيل الإجراء في السجل.`,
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
    <main className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-6">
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
        className="grid grid-cols-3 gap-2 p-1.5 rounded-2xl bg-[#050d20] border border-sky-400/20"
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
      </div>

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
                                الغرف التي فيها ({acc.rooms.length}):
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
                                      {r.rank && (
                                        <span className="text-amber-300">
                                          ({r.rank})
                                        </span>
                                      )}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>

                          {!acc.isDeveloper &&
                            acc.uid !== developerProfile.uid && (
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
                            )}
                        </div>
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
                            {msg.senderRank && (
                              <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/30 text-amber-200 font-semibold">
                                {msg.senderRank}
                              </span>
                            )}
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

              {/* Ranks */}
              <div className="space-y-2.5 pt-2 border-t border-sky-400/15">
                <p className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Shield className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
                  <span>قائمة الرتب</span>
                </p>

                <div className="flex flex-wrap gap-2">
                  {editRanks.map((rank, idx) => (
                    <span
                      key={rank}
                      className="inline-flex items-center gap-2 px-3 py-1 rounded-xl bg-[#050d20] border border-sky-400/30 text-xs sm:text-sm text-slate-100"
                    >
                      <span className="text-sky-400 font-mono-tabular">
                        {idx + 1}.
                      </span>
                      <span>{rank}</span>
                      {editRanks.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveEditRank(rank)}
                          aria-label={`حذف رتبة ${rank}`}
                          className="text-slate-400 hover:text-rose-300"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={editNewRank}
                    onChange={(e) => setEditNewRank(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddEditRank();
                      }
                    }}
                    maxLength={ROOM_CONSTRAINTS.rankMaxLength}
                    placeholder="إضافة رتبة جديدة..."
                    aria-label="إضافة رتبة جديدة"
                    className="flex-1 min-h-[40px] px-3 py-1.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm focus:border-[#00b4ff] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddEditRank}
                    className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-200 text-xs sm:text-sm font-semibold inline-flex items-center gap-1"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    <span>إضافة</span>
                  </button>
                </div>
              </div>

              {/* Allowed Members */}
              <div className="space-y-2.5 pt-2 border-t border-sky-400/15">
                <p className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <UserPlus
                    className="w-4 h-4 text-[#00b4ff]"
                    aria-hidden="true"
                  />
                  <span>الأعضاء المسموح لهم مسبقاً</span>
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                  <input
                    type="text"
                    value={editMemberName}
                    onChange={(e) => setEditMemberName(e.target.value)}
                    placeholder="اسم العضو..."
                    aria-label="اسم العضو المسموح له"
                    className="sm:col-span-2 min-h-[40px] px-3 py-1.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm focus:border-[#00b4ff] focus:outline-none"
                  />
                  <select
                    aria-label="رتبة العضو المسموح له"
                    value={
                      editRanks.includes(editMemberRank)
                        ? editMemberRank
                        : editRanks[editRanks.length - 1]
                    }
                    onChange={(e) => setEditMemberRank(e.target.value)}
                    className="sm:col-span-2 min-h-[40px] px-3 py-1.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm focus:border-[#00b4ff] focus:outline-none"
                  >
                    {editRanks.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleAddEditAllowedMember}
                    className="sm:col-span-1 min-h-[40px] px-3 py-1.5 rounded-xl border border-sky-400/40 bg-[#081530] text-sky-200 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    <span>إضافة</span>
                  </button>
                </div>

                {editAllowedMembers.length > 0 && (
                  <ul className="space-y-1.5">
                    {editAllowedMembers.map((m) => (
                      <li
                        key={m.name}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#050d20] border border-sky-400/20 text-xs sm:text-sm"
                      >
                        <span className="font-semibold text-slate-100">
                          {m.name}
                        </span>
                        <div className="flex items-center gap-2">
                          <select
                            aria-label={`رتبة ${m.name}`}
                            value={
                              editRanks.includes(m.rank)
                                ? m.rank
                                : editRanks[editRanks.length - 1]
                            }
                            onChange={(e) =>
                              setEditAllowedMembers((prev) =>
                                prev.map((item) =>
                                  item.name === m.name
                                    ? { ...item, rank: e.target.value }
                                    : item
                                )
                              )
                            }
                            className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#071127] border border-sky-400/30 text-white text-xs"
                          >
                            {editRanks.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() =>
                              setEditAllowedMembers((prev) =>
                                prev.filter((item) => item.name !== m.name)
                              )
                            }
                            aria-label={`إزالة ${m.name}`}
                            className="text-slate-400 hover:text-rose-300 p-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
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
    </main>
  );
}
