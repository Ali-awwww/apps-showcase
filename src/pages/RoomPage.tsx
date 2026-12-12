import {
  ArrowRight,
  Bell,
  BellOff,
  Check,
  ClipboardList,
  Clock,
  Copy,
  Download,
  Flag,
  Info,
  KeyRound,
  Link2,
  Lock,
  Mic,
  Paperclip,
  QrCode,
  Send,
  Settings,
  UserCheck,
  UserMinus,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import QRCode from 'qrcode';
import {
  ChangeEvent,
  FormEvent,
  KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AuthGatePanel } from '../components/AuthGatePanel';
import { MemberAvatar, PresetAvatarGlyph } from '../components/MemberAvatar';
import {
  RoomIdentityForm,
  type SavedRoomIdentityResult,
} from '../components/RoomIdentityForm';
import { MemberTypeChoice } from '../components/MemberTypeChoice';
import { RoomMembersPanel } from '../components/RoomMembersPanel';
import { RoomMessageMedia } from '../components/RoomMessageMedia';
import { SuspendedAccountNotice } from '../components/SuspendedAccountNotice';
import {
  hasCompletedRoomProfile,
  isPresetAvatarIconId,
  normalizeAvatarIdentity,
  PRESET_AVATAR_ICONS,
  type AvatarType,
} from '../lib/avatars';
import {
  assertCanUploadRoomMedia,
  SLOW_VIDEO_UPLOAD_NOTICE,
  uploadRoomMedia,
  uploadVoiceRoomMedia,
  validateMediaAttachmentInput,
} from '../lib/media';
import {
  formatVoiceDuration,
  isVoiceRecordingSupported,
  MAX_VOICE_DURATION_SEC,
  nextVoiceState,
  pickVoiceMimeType,
  VOICE_PERMISSION_DENIED_ERROR,
  VOICE_UNSUPPORTED_ERROR,
  type VoiceRecorderState,
} from '../lib/voice';
import { VoiceMessageBubble } from '../components/VoiceMessageBubble';
import {
  formatTypingText,
  partitionRoomMembersForPanel,
  PRESENCE_CLOCK_TICK_MS,
  PRESENCE_HEARTBEAT_MS,
  PRESENCE_TIMEOUT_MS,
  typingBeatDue,
  visibleTypingNames,
  type RoomPresenceRecord,
} from '../lib/presence';
import { buildRoomShareUrl, copyText } from '../lib/share';
import {
  clearResumeDraft,
  readResumeState,
  saveResumeState,
} from '../services/resume';
import {
  ROOM_ATTEMPT_LOCKOUT_MESSAGE,
  checkRoomAttempt,
  recordRoomAttempt,
} from '../services/room-attempt';
import {
  isAuthenticatedSession,
  isSuspendedSession,
  maySendFromBrowser,
  upsertUserRoomEntry,
  type AuthSessionState,
  type UserRoomRecord,
} from '../services/auth';
import {
  applyMentionChoice,
  filterMentionPickerMembers,
  findFirstUnreadMentionId,
  getMentionPickerQuery,
  resolveRoomMentions,
} from '../services/mentions';
import {
  changeOwnRoomIcon,
  chooseIconForJoin,
  ensureIconClaim,
  releaseIconClaim,
  usedIconsFromMembers,
} from '../services/iconClaims';
import { notifyMessageCreated } from '../services/notify';
import {
  getRoomMute,
  isPushSupported,
  maybeAskPushPermission,
  setRoomMute,
} from '../services/pushNotifications';
import {
  clearVisitorSessionForRoom,
  creatorMemberFromUserRoom,
  declareMemberType,
  deleteMessage,
  editOwnMessage,
  getCreatorSessionForRoom,
  getRoomMemberById,
  getVisitorSessionForRoom,
  healCreatorDuplicateMembers,
  joinRoomByCode,
  listRoomMembers,
  markRoomAsRead,
  markRoomPresenceOffline,
  MESSAGE_CONSTRAINTS,
  normalizeRoomCode,
  banMember,
  listRoomReports,
  listRoomTasks,
  setRoomTaskStatus,
  removeMember,
  unbanMember,
  REPORT_REASON_LABELS,
  submitRoomReport,
  repairRoomCodeSync,
  resolveCreatorDirectEntry,
  saveVisitorSessionForRoom,
  sendRoomMessage,
  submitJoinRequest,
  subscribeCreatorRoomState,
  subscribeJoinDecision,
  subscribeRoomMember,
  subscribeRoomMembers,
  subscribeRoomMessages,
  fetchRoomMemberMessages,
  readCachedRoomMessages,
  subscribeRoomPresence,
  subscribeRoomPublicInfo,
  updateRoomChatMode,
  updateOwnRoomMemberProfile,
  upsertRoomPresence,
  verifyRoomCodeAndFetchMembers,
  type CreatorRoomSession,
  type MemberType,
  type ReportReason,
  type RoomMemberRecord,
  type RoomReportRecord,
  type RoomTaskRecord,
  type RoomTasksResult,
  type RoomMessageRecord,
  type RoomSearchResult,
  type RoomTypingEntry,
} from '../services/rooms';
import type { CreatedRoomPayload } from './CreateRoomPage';

function formatMessageTime(date: Date | null): string {
  if (!date) return 'الآن';
  try {
    return new Intl.DateTimeFormat('ar-SA', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

type GateStep =
  | 'code'
  | 'member_type'
  | 'join_request'
  | 'pending_approval'
  | 'rejected'
  | 'removed'
  | 'banned'
  | 'unlocked';

interface RoomPageProps {
  roomId: string;
  authSession: AuthSessionState;
  userRooms: UserRoomRecord[];
  initialRoom?: CreatedRoomPayload | null;
  onBackHome: () => void;
  onBackRooms: () => void;
  onCreateAnother: () => void;
  onOpenJoinRequests: (roomId: string) => void;
  onOpenSettings: (roomId: string) => void;
}

export function RoomPage({
  roomId,
  authSession,
  userRooms,
  initialRoom,
  onBackHome,
  onBackRooms,
  onCreateAnother,
  onOpenJoinRequests,
  onOpenSettings,
}: RoomPageProps) {
  const hasInitialMatch =
    Boolean(initialRoom) && initialRoom?.roomId === roomId;

  const syncedUserRoom = useMemo<UserRoomRecord | null>(
    () => userRooms.find((item) => item.roomId === roomId) ?? null,
    [userRooms, roomId]
  );

  const savedCreatorSession = useMemo<CreatorRoomSession | null>(() => {
    if (syncedUserRoom?.role === 'creator' && syncedUserRoom.creatorToken) {
      return {
        roomId,
        roomName: syncedUserRoom.roomName || roomId,
        code: normalizeRoomCode(syncedUserRoom.roomCode),
        creatorToken: syncedUserRoom.creatorToken,
        creatorMemberId: syncedUserRoom.memberId ?? '',
        creatorName: syncedUserRoom.memberName || 'منشئ الغرفة',
      };
    }
    return getCreatorSessionForRoom(roomId);
  }, [roomId, syncedUserRoom]);

  // SPEC-SCR §2.2: the creator enters directly — derived from the synced
  // users/{uid}/rooms entry (role 'creator'), never from an in-memory flag.
  const shouldEnterDirectlyAsCreator =
    hasInitialMatch ||
    (syncedUserRoom?.role === 'creator' && Boolean(savedCreatorSession));

  const initialCreatorMember: RoomMemberRecord | null = useMemo(() => {
    if (hasInitialMatch && initialRoom) {
      return {
        id: initialRoom.creatorMemberId,
        name: initialRoom.creatorName,
        status: 'approved',
        roomCode: normalizeRoomCode(initialRoom.code),
        isCreator: true,
        ...(initialRoom.creatorAvatarType
          ? { avatarType: initialRoom.creatorAvatarType }
          : {}),
        ...(initialRoom.creatorAvatarIcon
          ? { avatarIcon: initialRoom.creatorAvatarIcon }
          : {}),
        ...(initialRoom.creatorAvatarUrl
          ? { avatarUrl: initialRoom.creatorAvatarUrl }
          : {}),
        createdAt: null,
        updatedAt: null,
      };
    }
    if (syncedUserRoom?.role === 'creator' && savedCreatorSession) {
      return creatorMemberFromUserRoom(syncedUserRoom, savedCreatorSession?.creatorMemberId);
    }
    return null;
  }, [hasInitialMatch, initialRoom, syncedUserRoom, savedCreatorSession]);

  const [roomInfo, setRoomInfo] = useState<RoomSearchResult | null>(() => {
    if (hasInitialMatch && initialRoom) {
      return {
        id: initialRoom.roomId,
        name: initialRoom.name,
        description: initialRoom.description,
        createdAt: new Date(),
      };
    }
    return null;
  });
  const [infoStatus, setInfoStatus] = useState<
    'loading' | 'ready' | 'not_found' | 'error'
  >(hasInitialMatch ? 'ready' : 'loading');

  const [verifiedCode, setVerifiedCode] = useState<string | null>(() => {
    if (hasInitialMatch && initialRoom) return normalizeRoomCode(initialRoom.code);
    if (syncedUserRoom?.role === 'creator' && savedCreatorSession) {
      return normalizeRoomCode(savedCreatorSession.code);
    }
    return null;
  });

  const [gateStep, setGateStep] = useState<GateStep>(() =>
    shouldEnterDirectlyAsCreator ? 'unlocked' : 'code'
  );
  const [activeMember, setActiveMember] = useState<RoomMemberRecord | null>(
    () => initialCreatorMember
  );
  const [isCreatorActive, setIsCreatorActive] = useState<boolean>(
    shouldEnterDirectlyAsCreator
  );
  const [pendingRequestId, setPendingRequestId] = useState<string | null>(null);

  const [codeInput, setCodeInput] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const [visitorName, setVisitorName] = useState(
    () => authSession.profile?.displayName ?? ''
  );
  const [visitorNameEdited, setVisitorNameEdited] = useState(false);
  const [isSubmittingRequest, setIsSubmittingRequest] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  // Member type declaration: chosen on the join-request form / the
  // code-join choice screen; existing members declare via the
  // blocking prompt on entry.
  const [joinRequestMemberType, setJoinRequestMemberType] =
    useState<MemberType | null>(null);
  const [typePromptBusy, setTypePromptBusy] = useState(false);
  const [typePromptError, setTypePromptError] = useState<string | null>(null);
  // SPEC-CHATAPI-1.0.0 §9 F5 (REV-B3): members visible to the joiner,
  // fetched once at code verification — the join picker greys out the
  // icons they hold. A visitor only sees a subset of the members,
  // so this is best-effort UX; the approval-time gate enforces it.
  const [joinMembers, setJoinMembers] = useState<RoomMemberRecord[]>([]);
  const [joinIconOverride, setJoinIconOverride] = useState<string | undefined>(
    undefined
  );
  const hydratedSyncedRoomRef = useRef<string | null>(null);

  const [members, setMembers] = useState<RoomMemberRecord[]>([]);
  const [pendingRequestsCount, setPendingRequestsCount] = useState(0);
  const [memberBusyId, setMemberBusyId] = useState<string | null>(null);
  const [memberActionError, setMemberActionError] = useState<string | null>(null);
  // SPEC-CHATAPI-1.0.0 §9 F5: changing my icon in this room.
  const [iconBusy, setIconBusy] = useState(false);
  const [iconError, setIconError] = useState<string | null>(null);
  const iconEnsureRef = useRef<string | null>(null);

  // Msgload fix: seed from the last-50 cache so re-entry never flashes empty.
  const [messages, setMessages] = useState<RoomMessageRecord[]>(() =>
    readCachedRoomMessages(roomId)
  );
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  // Member-messages panel: tap a sender name/avatar to see only that
  // member's messages, newest first, with a back button.
  const [memberPanel, setMemberPanel] = useState<{
    name: string;
    senderUid?: string;
    memberId?: string | null;
    avatarType?: AvatarType;
    avatarIcon?: string;
    avatarUrl?: string;
  } | null>(null);
  const [memberPanelServer, setMemberPanelServer] = useState<
    RoomMessageRecord[] | null
  >(null);
  useEffect(() => {
    setMemberPanelServer(null);
    if (!memberPanel?.senderUid) return;
    let cancelled = false;
    fetchRoomMemberMessages(roomId, memberPanel.senderUid)
      .then((list) => {
        if (!cancelled) setMemberPanelServer(list);
      })
      .catch(() => {
        // Local filtered list stays visible on any failure (2G/429).
      });
    return () => {
      cancelled = true;
    };
  }, [memberPanel, roomId]);

  const [messageText, setMessageText] = useState('');
  const [pendingMedia, setPendingMedia] = useState<{
    file: File;
    mediaType: 'image' | 'video';
    previewUrl: string;
  } | null>(null);
  // Voice messages: one composer state at a time (idle/recording/
  // preview/sending/failed), transitions via nextVoiceState.
  const [voiceState, setVoiceState] = useState<VoiceRecorderState>('idle');
  const [voiceElapsedSec, setVoiceElapsedSec] = useState(0);
  const [voicePreview, setVoicePreview] = useState<{
    blob: Blob;
    url: string;
    durationSec: number;
    mimeType?: string;
  } | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceUploadProgress, setVoiceUploadProgress] = useState<number | null>(
    null
  );
  const voiceRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceStartedAtRef = useRef(0);
  const voiceTimerRef = useRef<number | null>(null);
  const voiceDiscardRef = useRef(false);
  const voiceStartingRef = useRef(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);

  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [isRepairingCode, setIsRepairingCode] = useState(false);
  const [repairNotice, setRepairNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState(false);

  // SPEC-FULLSCREEN-1.0.0 §3.3: the room view — 'chat' (default) or
  // 'info'. The component remounts per roomId (key={decodedRoomId} in
  // App), so the view resets to chat when the room changes; leaving
  // the room unmounts it. No new route: the browser back button from
  // either view returns to the room list, as before.
  const [roomView, setRoomView] = useState<'chat' | 'info'>('chat');

  // SPEC-NOTIF-1.1.0 §10-1 (B12) — per-room mute (the bell in the chat
  // header). Loaded when the chat unlocks; null while unknown.
  const [roomMuted, setRoomMuted] = useState<boolean | null>(null);
  const [muteBusy, setMuteBusy] = useState(false);
  useEffect(() => {
    if (gateStep !== 'unlocked' || !isPushSupported()) return;
    let cancelled = false;
    getRoomMute(roomId)
      .then((muted) => {
        if (!cancelled) setRoomMuted(muted);
      })
      .catch(() => {
        if (!cancelled) setRoomMuted(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateStep, roomId]);

  const toggleRoomMute = async () => {
    if (muteBusy || roomMuted === null) return;
    setMuteBusy(true);
    try {
      setRoomMuted(await setRoomMute(roomId, !roomMuted));
    } catch {
      // The bell keeps its previous state; the error stays silent —
      // muting is a preference, never a blocking action.
    } finally {
      setMuteBusy(false);
    }
  };

  // SPEC-ROOMUX R3.3: message actions — session-only state, never persisted
  // in the SCR resume (leaving mid-reply drops the target).
  const [replyTarget, setReplyTarget] = useState<{
    id: string;
    senderName: string;
    snippet: string;
  } | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(
    null
  );
  const [messageActionError, setMessageActionError] = useState<{
    messageId: string;
    text: string;
  } | null>(null);
  const [messageActionBusyId, setMessageActionBusyId] = useState<string | null>(
    null
  );
  // SPEC-LAUNCH-ITEM2: reporting a message — session-only state, never
  // persisted. The reporter's identity never leaves the client except
  // to the server; the UI shows only the confirmation.
  const [reportingMessageId, setReportingMessageId] = useState<string | null>(
    null
  );
  const [reportReason, setReportReason] = useState<ReportReason>('abuse');
  const [reportDetails, setReportDetails] = useState('');
  const [reportBusy, setReportBusy] = useState(false);
  const [reportedMessageIds, setReportedMessageIds] = useState<Set<string>>(
    () => new Set()
  );
  const [reportError, setReportError] = useState<{
    messageId: string;
    text: string;
  } | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<
    string | null
  >(null);
  const [presences, setPresences] = useState<RoomPresenceRecord[]>([]);
  const [presenceNowMs, setPresenceNowMs] = useState<number>(() => Date.now());
  // SPEC-TYPING-1.0.0 §4.3: who is typing, from the 5 s version tick
  // (onVersion stores it on every tick, membersVersion or not).
  const [typingList, setTypingList] = useState<RoomTypingEntry[]>([]);
  // Chat modes (0012)
  const [chatMode, setChatMode] = useState<'normal' | 'vip'>('normal');
  const [vipSpeakers, setVipSpeakers] = useState<string[]>([]);
  // VIP auto-expiry (0014): ISO end time; version tick + local clock
  // flip the room back to normal when it passes.
  const [vipUntil, setVipUntil] = useState<string | null>(null);
  const [chatModeBusy, setChatModeBusy] = useState(false);
  const [chatModeError, setChatModeError] = useState<string | null>(null);
  const [vipPickerOpen, setVipPickerOpen] = useState(false);
  // Room tasks (0015): task source + my pending count ride the
  // version tick; the «مهامي» panel loads on open.
  const [taskSourceUid, setTaskSourceUid] = useState<string | null>(null);
  const [myPendingTaskCount, setMyPendingTaskCount] = useState(0);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [tasksData, setTasksData] = useState<RoomTasksResult | null>(null);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [taskBusyId, setTaskBusyId] = useState<string | null>(null);
  const openTasksPanel = async () => {
    setTasksOpen(true);
    setTasksLoading(true);
    setTasksError(null);
    try {
      const data = await listRoomTasks(roomId);
      setTasksData(data);
      setTaskSourceUid(data.taskSourceUid);
      setMyPendingTaskCount(data.myPendingCount);
    } catch (e) {
      setTasksError(e instanceof Error ? e.message : 'تعذر تحميل المهام.');
    } finally {
      setTasksLoading(false);
    }
  };
  const handleToggleTask = async (task: RoomTaskRecord) => {
    if (taskBusyId) return;
    setTaskBusyId(task.id);
    setTasksError(null);
    try {
      const updated = await setRoomTaskStatus(
        roomId,
        task.id,
        task.status === 'done' ? 'pending' : 'done'
      );
      setTasksData((prev) => {
        if (!prev) return prev;
        const swap = (list: RoomTaskRecord[]) =>
          list.map((t) => (t.id === updated.id ? updated : t));
        const myTasks = swap(prev.myTasks);
        return {
          ...prev,
          myTasks,
          myPendingCount: myTasks.filter((t) => t.status === 'pending').length,
          allTasks: prev.allTasks ? swap(prev.allTasks) : null,
        };
      });
      setMyPendingTaskCount((n) =>
        Math.max(0, n + (updated.status === 'done' ? -1 : 1))
      );
    } catch (e) {
      setTasksError(e instanceof Error ? e.message : 'تعذر تحديث المهمة.');
    } finally {
      setTaskBusyId(null);
    }
  };
  const [onboardingDoneLocally, setOnboardingDoneLocally] = useState(false);
  const lastSyncedProfileSigRef = useRef<string | null>(null);
  // SPEC-JOINCODE-1.0.0 D9: a verified code whose owner still needs
  // onboarding waits here — the direct join runs automatically once the
  // profile is saved, with no extra tap.
  const pendingDirectJoinRef = useRef<{
    code: string;
    name?: string;
    avatar?: {
      avatarType?: AvatarType;
      avatarIcon?: string;
      avatarUrl?: string;
    };
  } | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  // SPEC-CHATSCREEN R2.2 (Q2): the messages area owns the scroll now —
  // the container ref restores the resume position into its scrollTop, and
  // the scrollTop ref remembers the reading position for the resume save
  // (a plain ref survives unmount, when the container ref is already null).
  const messagesListRef = useRef<HTMLDivElement | null>(null);
  const messagesScrollTopRef = useRef<number>(0);
  const prevMessageCountRef = useRef<number>(0);
  // SPEC-CHATAPI-1.0.0 §9 F3: jump to the first unread mention once per
  // room visit (not on every new message).
  const mentionJumpRef = useRef<string | null>(null);
  // SPEC-SCR §3 (resume): latest draft + uid for the unmount/pagehide
  // save — refs so the cleanup reads the live values, not a stale closure.
  const messageTextRef = useRef(messageText);
  messageTextRef.current = messageText;
  const currentUidRef = useRef<string | null>(authSession.user?.uid ?? null);
  currentUidRef.current = authSession.user?.uid ?? null;
  const resumeRestoredRef = useRef<string | null>(null);
  const resumeScrollDoneRef = useRef(false);
  // SPEC-SCR §2.2: heal the creator's duplicate member docs once per visit.
  const healedRoomRef = useRef<string | null>(null);

  const roomUrl = useMemo(() => buildRoomShareUrl(roomId), [roomId]);

  useEffect(() => {
    if (!visitorNameEdited && authSession.profile?.displayName) {
      setVisitorName(authSession.profile.displayName);
    }
  }, [authSession.profile?.displayName, visitorNameEdited]);

  // Reset per-user onboarding completion cache when authenticated account switches.
  useEffect(() => {
    setOnboardingDoneLocally(false);
    lastSyncedProfileSigRef.current = null;
  }, [authSession.user?.uid]);

  // Reset room gate state if the user signs out.
  useEffect(() => {
    if (authSession.authReady && !authSession.user) {
      hydratedSyncedRoomRef.current = null;
      healedRoomRef.current = null;
      resumeRestoredRef.current = null;
      resumeScrollDoneRef.current = false;
      setPresences([]);
      setRoomView('chat');
      setReplyTarget(null);
      setEditingMessageId(null);
      setConfirmingDeleteId(null);
      setMessageActionError(null);
      if (!hasInitialMatch) {
        setVerifiedCode(null);
        setActiveMember(null);
        setIsCreatorActive(false);
        setPendingRequestId(null);
        setGateStep('code');
      }
    }
  }, [authSession.authReady, authSession.user, hasInitialMatch]);

  const needsOnboarding = Boolean(
    authSession.authReady &&
      authSession.user &&
      !isSuspendedSession(authSession) &&
      gateStep !== 'code' &&
      gateStep !== 'rejected' &&
      gateStep !== 'removed' &&
      gateStep !== 'banned' &&
      !onboardingDoneLocally &&
      !hasCompletedRoomProfile(authSession.profile)
  );

  // Hydrate room state across sessions/devices from synced Firestore userRooms.
  useEffect(() => {
    if (
      !authSession.user ||
      hasInitialMatch ||
      !syncedUserRoom
    ) {
      return;
    }

    const hydrateKey = `${authSession.user.uid}:${roomId}:${syncedUserRoom.role}:${syncedUserRoom.memberId ?? ''}:${syncedUserRoom.requestId ?? ''}`;
    if (hydratedSyncedRoomRef.current === hydrateKey) {
      return;
    }

    let cancelled = false;

    // SPEC-SCR §2.2: a synced entry with role 'creator' unlocks directly
    // on ANY visit — no code, no join request, no in-memory flag.
    // Fix round (REVIEW N1): the shipped path goes through the tested
    // resolver contract (resolveCreatorDirectEntry) — no inline
    // re-implementation that can drift from the tested contract.
    if (syncedUserRoom.role === 'creator') {
      const creatorResolution = resolveCreatorDirectEntry({
        userRoom: syncedUserRoom,
        uid: authSession.user.uid,
        fallbackMemberId: savedCreatorSession?.creatorMemberId,
      });
      if (creatorResolution.canEnter && creatorResolution.member) {
        const normalizedSyncedCode = normalizeRoomCode(syncedUserRoom.roomCode);
        hydratedSyncedRoomRef.current = hydrateKey;
        setVerifiedCode(normalizedSyncedCode);
        setIsCreatorActive(true);
        setActiveMember(creatorResolution.member);
        setGateStep('unlocked');
        return;
      }
      // No token on the synced entry: verify against the live member docs
      // before unlocking — a creator doc deleted server-side must not unlock.
      hydratedSyncedRoomRef.current = hydrateKey;
      void verifyRoomCodeAndFetchMembers(
        roomId,
        normalizeRoomCode(syncedUserRoom.roomCode)
      )
        .then((roomMembers) => {
          if (cancelled || !authSession.user) return;
          const liveResolution = resolveCreatorDirectEntry({
            userRoom: syncedUserRoom,
            members: roomMembers,
            uid: authSession.user.uid,
          });
          if (!liveResolution.canEnter || !liveResolution.member) return;
          setVerifiedCode(
            normalizeRoomCode(
              liveResolution.member.roomCode || syncedUserRoom.roomCode
            )
          );
          setIsCreatorActive(true);
          setActiveMember(liveResolution.member);
          setGateStep('unlocked');
        })
        .catch(() => {
          // Stay at the code gate; the user can proceed manually.
        });
      return;
    }

    if (gateStep !== 'code') {
      return;
    }

    if (syncedUserRoom.role === 'member' && syncedUserRoom.memberId) {
      hydratedSyncedRoomRef.current = hydrateKey;
      void getRoomMemberById(roomId, syncedUserRoom.memberId)
        .then(async (member) => {
          if (cancelled || !member) return;
          const liveCode = normalizeRoomCode(
            member.roomCode || syncedUserRoom.roomCode
          );
          setVerifiedCode(liveCode);
          if (
            (member.status === 'removed' || member.status === 'banned') &&
            !member.isCreator
          ) {
            setActiveMember(member);
            setGateStep(member.status === 'banned' ? 'banned' : 'removed');
            if (authSession.user) {
              void upsertUserRoomEntry(authSession.user.uid, {
                roomId,
                roomName: roomInfo?.name || syncedUserRoom.roomName || roomId,
                role: 'removed',
                roomCode: liveCode,
                memberId: member.id,
                memberName: member.name,
              });
            }
          } else {
            // SPEC-SCR §3.6.3.5: keep the synced entry on the live code —
            // the members list rule requires entry.roomCode == live code.
            // A stale entry (e.g. after a creator code repair, which
            // rewrites member docs but not members' entries) would
            // otherwise lock this member out of the list he can enter.
            // Awaited BEFORE unlocking, so the members subscription
            // (which starts on unlock) always sees a fresh code.
            if (
              authSession.user &&
              normalizeRoomCode(syncedUserRoom.roomCode) !== liveCode
            ) {
              try {
                await upsertUserRoomEntry(authSession.user.uid, {
                  roomId,
                  roomName:
                    roomInfo?.name || syncedUserRoom.roomName || roomId,
                  role: 'member',
                  roomCode: liveCode,
                  memberId: member.id,
                  memberName: member.name,
                });
              } catch {
                // Entry stays stale; the user can still enter the room.
                // Best-effort — entry never blocks entry.
              }
            }
            if (cancelled) return;
            setActiveMember(member);
            setGateStep('unlocked');
          }
        })
        .catch(() => {
          // Allow user to proceed manually via room code.
        });
    } else if (syncedUserRoom.role === 'pending' && syncedUserRoom.requestId) {
      hydratedSyncedRoomRef.current = hydrateKey;
      setVerifiedCode(normalizeRoomCode(syncedUserRoom.roomCode));
      setPendingRequestId(syncedUserRoom.requestId);
      setGateStep('pending_approval');
    } else if (syncedUserRoom.role === 'rejected') {
      hydratedSyncedRoomRef.current = hydrateKey;
      setVerifiedCode(normalizeRoomCode(syncedUserRoom.roomCode));
      setGateStep('rejected');
    } else if (syncedUserRoom.role === 'removed') {
      hydratedSyncedRoomRef.current = hydrateKey;
      setVerifiedCode(normalizeRoomCode(syncedUserRoom.roomCode));
      setGateStep('removed');
    }

    return () => {
      cancelled = true;
    };
  }, [
    authSession.user,
    hasInitialMatch,
    syncedUserRoom,
    roomId,
    gateStep,
    roomInfo?.name,
  ]);

  useEffect(() => {
    let active = true;
    if (!hasInitialMatch) {
      setInfoStatus('loading');
    }
    const unsubInfo = subscribeRoomPublicInfo(
      roomId,
      (info) => {
        if (!active) return;
        if (!info) {
          if (!hasInitialMatch) {
            setRoomInfo(null);
            setInfoStatus('not_found');
          }
        } else {
          setRoomInfo(info);
          setInfoStatus('ready');
        }
      },
      () => {
        if (!active) return;
        if (!hasInitialMatch) {
          setInfoStatus('error');
        }
      }
    );

    return () => {
      active = false;
      unsubInfo();
    };
  }, [roomId, hasInitialMatch]);

  useEffect(() => {
    if (gateStep !== 'unlocked' || !verifiedCode) {
      return;
    }
    let active = true;
    setQrDataUrl(null);
    setQrError(false);

    QRCode.toDataURL(roomUrl, {
      width: 256,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#030712',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (active) {
          setQrDataUrl(url);
        }
      })
      .catch(() => {
        if (active) {
          setQrError(true);
        }
      });

    return () => {
      active = false;
    };
  }, [roomUrl, gateStep, verifiedCode]);

  // Listen in real time to creator decision when visitor is waiting for approval.
  useEffect(() => {
    if (
      !authSession.user ||
      gateStep !== 'pending_approval' ||
      !pendingRequestId ||
      !verifiedCode
    ) {
      return;
    }

    const uid = authSession.user.uid;
    const unsubscribe = subscribeJoinDecision(
      roomId,
      pendingRequestId,
      (decision) => {
        if (!decision) return;
        // SPEC-SCR §2.2: a legacy pending entry for a creator must never
        // downgrade the synced role to 'member' — the approval confirms
        // the creator doc. Unlock as creator and leave the entry alone.
        if (syncedUserRoom?.role === 'creator') {
          setIsCreatorActive(true);
          setActiveMember(creatorMemberFromUserRoom(syncedUserRoom, savedCreatorSession?.creatorMemberId));
          setGateStep('unlocked');
          return;
        }
        if (decision.status === 'approved' && decision.memberId) {
          const latestCode = verifiedCode;
          const approvedMember: RoomMemberRecord = {
            id: decision.memberId,
            name: decision.name,
            status: 'approved',
            roomCode: latestCode,
            isCreator: false,
            createdAt: null,
            updatedAt: null,
          };
          saveVisitorSessionForRoom({
            roomId,
            code: latestCode,
            requestId: pendingRequestId,
            memberId: decision.memberId,
            memberName: decision.name,
            status: 'approved',
          });
          void upsertUserRoomEntry(uid, {
            roomId,
            roomName: roomInfo?.name || syncedUserRoom?.roomName || roomId,
            role: 'member',
            roomCode: latestCode,
            memberId: decision.memberId,
            requestId: pendingRequestId,
            memberName: decision.name,
          });
          if (latestCode !== verifiedCode) {
            setVerifiedCode(latestCode);
          }
          setActiveMember(approvedMember);
          setGateStep('unlocked');
        } else if (decision.status === 'rejected') {
          saveVisitorSessionForRoom({
            roomId,
            code: verifiedCode,
            requestId: pendingRequestId,
            memberName: decision.name,
            status: 'rejected',
          });
          void upsertUserRoomEntry(uid, {
            roomId,
            roomName: roomInfo?.name || syncedUserRoom?.roomName || roomId,
            role: 'rejected',
            roomCode: verifiedCode,
            requestId: pendingRequestId,
            memberName: decision.name,
          });
          setGateStep('rejected');
        }
      }
    );

    return () => {
      unsubscribe();
    };
  }, [
    authSession.user,
    roomId,
    gateStep,
    pendingRequestId,
    verifiedCode,
    roomInfo?.name,
    syncedUserRoom,
  ]);

  // Real-time messages, members, own member status, and pending requests count once unlocked.
  useEffect(() => {
    if (
      gateStep !== 'unlocked' ||
      needsOnboarding ||
      !verifiedCode ||
      !authSession.user ||
      isSuspendedSession(authSession)
    ) {
      return;
    }

    const uid = authSession.user.uid;
    setMessagesLoading(true);
    setMessagesError(null);

    // Own-member updates (room code change, removal) arrive from the
    // own-member subscription AND from the version tick below — one
    // handler for both, so a removed viewer is expelled either way.
    const handleOwnMemberUpdate = (updated: RoomMemberRecord | null) => {
      if (!updated) return;
      const nextCode = updated.roomCode || verifiedCode;
      if (nextCode !== verifiedCode) {
        setVerifiedCode(nextCode);
      }
      if (
        (updated.status === 'removed' || updated.status === 'banned') &&
        !updated.isCreator
      ) {
        saveVisitorSessionForRoom({
          roomId,
          code: nextCode,
          memberId: updated.id,
          memberName: updated.name,
          status: 'removed',
        });
        void upsertUserRoomEntry(uid, {
          roomId,
          roomName: roomInfo?.name || syncedUserRoom?.roomName || roomId,
          role: 'removed',
          roomCode: nextCode,
          memberId: updated.id,
          memberName: updated.name,
        });
        setActiveMember(updated);
        setGateStep(updated.status === 'banned' ? 'banned' : 'removed');
      } else {
        if (!updated.isCreator) {
          saveVisitorSessionForRoom({
            roomId,
            code: nextCode,
            memberId: updated.id,
            memberName: updated.name,
            status: 'approved',
          });
          if (nextCode !== verifiedCode) {
            void upsertUserRoomEntry(uid, {
              roomId,
              roomName: roomInfo?.name || syncedUserRoom?.roomName || roomId,
              role: 'member',
              roomCode: nextCode,
              memberId: updated.id,
              memberName: updated.name,
            });
          }
        }
        setActiveMember(updated);
      }
    };

    // B2 (§7.1): the member list is re-fetched ONLY when
    // membersVersion changes. The first version tick only establishes
    // the baseline — the one-shot subscribeRoomMembers load below
    // already fetched the list.
    let lastMembersVersion: number | null = null;
    const unsubMessages = subscribeRoomMessages(
      roomId,
      verifiedCode,
      (nextMessages) => {
        setMessages(nextMessages);
        setMessagesLoading(false);
        setMessagesError(null);
      },
      () => {
        setMessagesLoading(false);
        setMessagesError('تعذر تحديث سجل الرسائل تلقائياً. حاول تحديث الصفحة.');
      },
      {
        onVersion: (version) => {
          // SPEC-TYPING-1.0.0 §4.3: the typing list rides every
          // version tick — stored even on the first tick, before the
          // membersVersion baseline below returns early.
          setTypingList(version.typing ?? []);
          setChatMode(version.chatMode ?? 'normal');
          setVipSpeakers(version.vipSpeakers ?? []);
          setVipUntil(version.vipUntil ?? null);
          setTaskSourceUid(version.taskSourceUid ?? null);
          setMyPendingTaskCount(version.myPendingTaskCount ?? 0);
          if (lastMembersVersion === null) {
            lastMembersVersion = version.membersVersion;
            return;
          }
          if (version.membersVersion === lastMembersVersion) return;
          lastMembersVersion = version.membersVersion;
          void listRoomMembers(roomId)
            .then((list) => {
              setMembers(list);
              // A removal of the viewer lands here too: the own-member
              // subscription only loads on entry/focus, so the version
              // tick is what expels a removed member from the UI.
              if (activeMember && !activeMember.isCreator) {
                const mine = list.find((m) => m.id === activeMember.id);
                if (
                  !mine ||
                  mine.status === 'removed' ||
                  mine.status === 'banned'
                ) {
                  handleOwnMemberUpdate(
                    mine ?? { ...activeMember, status: 'removed' as const }
                  );
                }
              }
            })
            .catch(() => undefined);
        },
      }
    );

    // SPEC-SCR §3.6.3.5: every approved member lists every approved
    // member — the old viewer-only scoping hid everyone except the viewer
    // (and made the creator tag impossible in the bottom list).
    const unsubMembers = subscribeRoomMembers(
      roomId,
      verifiedCode,
      (list) => {
        setMembers(list);
      }
    );

    let unsubOwnMember: (() => void) | undefined;
    if (activeMember) {
      unsubOwnMember = subscribeRoomMember(
        roomId,
        activeMember.id,
        handleOwnMemberUpdate
      );
    }

    let unsubCreatorState: (() => void) | undefined;
    if (isCreatorActive) {
      unsubCreatorState = subscribeCreatorRoomState(
        roomId,
        verifiedCode,
        (state) => {
          const pending = state.requests.filter((r) => r.decision === null).length;
          setPendingRequestsCount(pending);
        }
      );
    }

    return () => {
      unsubMessages();
      unsubMembers();
      unsubOwnMember?.();
      unsubCreatorState?.();
    };
  }, [
    authSession.user,
    roomId,
    gateStep,
    needsOnboarding,
    verifiedCode,
    activeMember?.id,
    activeMember?.isCreator,
    isCreatorActive,
    roomInfo?.name,
    syncedUserRoom?.roomName,
  ]);

  // Keep member doc synced when user edits displayName or avatar in AccountPage.
  useEffect(() => {
    if (
      gateStep !== 'unlocked' ||
      needsOnboarding ||
      !verifiedCode ||
      !authSession.user ||
      !authSession.profile ||
      isSuspendedSession(authSession) ||
      !activeMember?.id ||
      activeMember.status !== 'approved' ||
      !hasCompletedRoomProfile(authSession.profile)
    ) {
      return;
    }

    const desiredName =
      authSession.profile.displayName.trim() || activeMember.name;
    const desiredAvatar = normalizeAvatarIdentity({
      avatarType: authSession.profile.avatarType,
      avatarIcon: authSession.profile.avatarIcon,
      avatarUrl: authSession.profile.avatarUrl,
    });
    const currentAvatar = normalizeAvatarIdentity({
      avatarType: activeMember.avatarType,
      avatarIcon: activeMember.avatarIcon,
      avatarUrl: activeMember.avatarUrl,
    });

    const needsSync =
      desiredName !== activeMember.name ||
      desiredAvatar.avatarType !== currentAvatar.avatarType ||
      desiredAvatar.avatarIcon !== currentAvatar.avatarIcon ||
      desiredAvatar.avatarUrl !== currentAvatar.avatarUrl;

    if (!needsSync) return;

    const sig = `${roomId}:${activeMember.id}:${desiredName}:${desiredAvatar.avatarType}:${desiredAvatar.avatarIcon}:${desiredAvatar.avatarUrl ?? ''}`;
    if (lastSyncedProfileSigRef.current === sig) return;
    lastSyncedProfileSigRef.current = sig;

    void updateOwnRoomMemberProfile(roomId, activeMember.id, verifiedCode, {
      name: desiredName,
      avatarType: desiredAvatar.avatarType,
      avatarIcon: desiredAvatar.avatarIcon,
      avatarUrl: desiredAvatar.avatarUrl,
    })
      .then(() => {
        setActiveMember((prev) =>
          prev && prev.id === activeMember.id
            ? {
                ...prev,
                name: desiredName,
                avatarType: desiredAvatar.avatarType,
                avatarIcon: desiredAvatar.avatarIcon,
                avatarUrl: desiredAvatar.avatarUrl,
              }
            : prev
        );
      })
      .catch(() => {
        // Non-fatal; allow user to continue normally.
      });
  }, [
    gateStep,
    needsOnboarding,
    verifiedCode,
    authSession.user,
    authSession.profile,
    activeMember?.id,
    activeMember?.status,
    activeMember?.name,
    activeMember?.avatarType,
    activeMember?.avatarIcon,
    activeMember?.avatarUrl,
    roomId,
  ]);

  // SPEC-TYPING-1.0.0 §4.1/§4.2 — typing beats: one POST per 3 s
  // while typing (throttled by ref, never per keystroke), one clear
  // beat on send / empty box / leaving the chat view. Fire-and-forget,
  // one attempt, never blocks typing or sending — a missed beat is
  // covered by the next one, and the 5 s server expiry hides the
  // indicator on its own.
  const lastTypingBeatRef = useRef<number | null>(null);
  const typingClearedRef = useRef(true);
  const typingPresencePayload = () => {
    if (!verifiedCode || !activeMember || activeMember.status !== 'approved') {
      return null;
    }
    const avatar = normalizeAvatarIdentity({
      avatarType:
        activeMember.avatarType ?? authSession.profile?.avatarType,
      avatarIcon:
        activeMember.avatarIcon ?? authSession.profile?.avatarIcon,
      avatarUrl: activeMember.avatarUrl ?? authSession.profile?.avatarUrl,
    });
    return {
      code: verifiedCode,
      memberId: activeMember.id,
      name: activeMember.name,
      isCreator: activeMember.isCreator,
      avatarType: avatar.avatarType,
      avatarIcon: avatar.avatarIcon,
      avatarUrl: avatar.avatarUrl,
    };
  };
  const noteTyping = () => {
    if (gateStep !== 'unlocked' || roomView !== 'chat') return;
    const nowMs = Date.now();
    if (!typingBeatDue(lastTypingBeatRef.current, nowMs)) return;
    const payload = typingPresencePayload();
    if (!payload) return;
    const { code, ...presence } = payload;
    lastTypingBeatRef.current = nowMs;
    typingClearedRef.current = false;
    void upsertRoomPresence(roomId, code, {
      ...presence,
      isOnline: true,
      isTyping: true,
    }).catch(() => {
      // A missed beat never blocks typing — the next one follows in 3 s.
    });
  };
  const clearTyping = () => {
    if (typingClearedRef.current) return;
    const payload = typingPresencePayload();
    if (!payload) return;
    const { code, ...presence } = payload;
    typingClearedRef.current = true;
    lastTypingBeatRef.current = null;
    void upsertRoomPresence(roomId, code, {
      ...presence,
      isOnline: true,
      isTyping: false,
    }).catch(() => {
      // Best effort — the 5 s expiry hides the indicator on its own.
    });
  };

  // SPEC-TYPING-1.0.0 §4.2: switching to the info view unmounts the
  // composer but NOT the presence effect, so the indicator is cleared
  // explicitly here.
  useEffect(() => {
    if (roomView === 'info') clearTyping();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomView]);

  // Room-scoped presence subscription & 1-minute heartbeat (zero tracking outside RoomPage).
  useEffect(() => {
    if (
      gateStep !== 'unlocked' ||
      needsOnboarding ||
      !verifiedCode ||
      !authSession.user ||
      isSuspendedSession(authSession) ||
      !activeMember?.id ||
      activeMember.status !== 'approved'
    ) {
      return;
    }

    const effectiveAvatar = normalizeAvatarIdentity({
      avatarType:
        activeMember.avatarType ?? authSession.profile?.avatarType,
      avatarIcon:
        activeMember.avatarIcon ?? authSession.profile?.avatarIcon,
      avatarUrl: activeMember.avatarUrl ?? authSession.profile?.avatarUrl,
    });

    const presencePayload = {
      memberId: activeMember.id,
      name: activeMember.name,
      isCreator: activeMember.isCreator,
      avatarType: effectiveAvatar.avatarType,
      avatarIcon: effectiveAvatar.avatarIcon,
      avatarUrl: effectiveAvatar.avatarUrl,
    };

    const unsubPresence = subscribeRoomPresence(
      roomId,
      verifiedCode,
      (list) => {
        setPresences(list);
        setPresenceNowMs(Date.now());
      }
    );

    const sendHeartbeat = () => {
      void upsertRoomPresence(roomId, verifiedCode, {
        ...presencePayload,
        isOnline: true,
      }).catch(() => {
        // Ignore transient offline heartbeat errors.
      });
    };

    sendHeartbeat();
    const heartbeatTimer = window.setInterval(sendHeartbeat, PRESENCE_HEARTBEAT_MS);
    const expiryClockTimer = window.setInterval(() => {
      setPresenceNowMs(Date.now());
    }, PRESENCE_CLOCK_TICK_MS);

    const markOfflineNow = () => {
      // SPEC-TYPING-1.0.0 §4.2: leaving clears the typing indicator
      // in the same best-effort beat that marks the member offline.
      void markRoomPresenceOffline(roomId, verifiedCode, {
        ...presencePayload,
        isTyping: false,
      }).catch(() => {
        // Ignore best-effort leave error.
      });
    };

    window.addEventListener('pagehide', markOfflineNow);
    window.addEventListener('beforeunload', markOfflineNow);

    return () => {
      window.clearInterval(heartbeatTimer);
      window.clearInterval(expiryClockTimer);
      window.removeEventListener('pagehide', markOfflineNow);
      window.removeEventListener('beforeunload', markOfflineNow);
      unsubPresence();
      markOfflineNow();
    };
  }, [
    gateStep,
    needsOnboarding,
    verifiedCode,
    roomId,
    authSession.user,
    authSession.profile?.status,
    authSession.profile?.avatarType,
    authSession.profile?.avatarIcon,
    authSession.profile?.avatarUrl,
    activeMember?.id,
    activeMember?.name,
    activeMember?.status,
    activeMember?.isCreator,
    activeMember?.avatarType,
    activeMember?.avatarIcon,
    activeMember?.avatarUrl,
  ]);

  useEffect(() => {
    if (
      prevMessageCountRef.current > 0 &&
      messages.length > prevMessageCountRef.current
    ) {
      messagesEndRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }
    prevMessageCountRef.current = messages.length;
  }, [messages.length]);

  // SPEC-CHATAPI-1.0.0 §9 F3: on entering a room, jump once to the
  // first unread mention (if any), then mark the room read so the «@»
  // badge clears. Reading continues to update lastReadAt (throttled
  // to once per 30s inside markRoomAsRead) as new messages arrive.
  useEffect(() => {
    if (
      gateStep !== 'unlocked' ||
      messagesLoading ||
      messages.length === 0 ||
      !authSession.user
    ) {
      return;
    }
    const uid = authSession.user.uid;
    if (mentionJumpRef.current !== roomId) {
      mentionJumpRef.current = roomId;
      const firstId = findFirstUnreadMentionId(
        messages,
        uid,
        syncedUserRoom?.lastReadAt ?? null
      );
      if (firstId) handleJumpToMessage(firstId);
    }
    void markRoomAsRead(roomId, uid);
  }, [
    gateStep,
    messages,
    messagesLoading,
    roomId,
    authSession.user,
    syncedUserRoom?.lastReadAt,
  ]);

  // SPEC-SCR §2.2: when the creator enters, mark any extra non-creator
  // APPROVED docs for his uid as 'removed' (rules forbid deleting member
  // docs, so cleanup reuses the creator-proof batch path). Once per
  // visit, fire-and-forget — entry never depends on it.
  // Fix round (REVIEW N2): the token comes from the synced userRooms
  // entry first, so the heal runs on a fresh device/browser too — the
  // local creator session is only the fallback.
  useEffect(() => {
    if (!isCreatorActive || gateStep !== 'unlocked' || !verifiedCode) return;
    if (!authSession.user) return;
    const healToken =
      syncedUserRoom?.creatorToken ?? savedCreatorSession?.creatorToken;
    if (!healToken) return;
    if (members.length === 0) return;
    const healKey = `${authSession.user.uid}:${roomId}`;
    if (healedRoomRef.current === healKey) return;
    healedRoomRef.current = healKey;
    void healCreatorDuplicateMembers(
      roomId,
      verifiedCode,
      healToken,
      authSession.user.uid,
      members
    ).catch(() => {
      // Best-effort cleanup; entry never depends on it.
    });
  }, [
    isCreatorActive,
    gateStep,
    verifiedCode,
    authSession.user,
    syncedUserRoom,
    savedCreatorSession,
    members,
    roomId,
  ]);

  // SPEC-SCR §3: restore the unsent draft once per room visit, into the
  // empty input only — never overwrite what the user already typed.
  useEffect(() => {
    if (gateStep !== 'unlocked' || !authSession.user) return;
    const key = `${authSession.user.uid}:${roomId}`;
    if (resumeRestoredRef.current === key) return;
    resumeRestoredRef.current = key;
    const resume = readResumeState(authSession.user.uid);
    if (resume && resume.roomId === roomId && resume.draft) {
      setMessageText((prev) => (prev ? prev : resume.draft));
    }
  }, [gateStep, authSession.user, roomId]);

  // SPEC-SCR §3 + SPEC-ROOMUX R2: on entry, restore the reading position
  // once, after the messages have loaded; with no resume position, land
  // on the last message instead. Once per visit (resumeScrollDoneRef) —
  // it never re-fires on re-renders and never fights the new-message
  // auto-scroll (which only fires when the count grows from > 0).
  useEffect(() => {
    if (gateStep !== 'unlocked' || messagesLoading || messages.length === 0) {
      return;
    }
    if (resumeScrollDoneRef.current) return;
    resumeScrollDoneRef.current = true;
    const uid = authSession.user?.uid;
    const resume = uid ? readResumeState(uid) : null;
    if (resume && resume.roomId === roomId && resume.scrollY > 0) {
      // SPEC-CHATSCREEN Q2: the messages container owns the scroll now —
      // the stored position restores into its scrollTop, not window.scrollY.
      // The stored field name stays `scrollY` (resume schema unchanged).
      if (messagesListRef.current) {
        messagesListRef.current.scrollTop = resume.scrollY;
        messagesScrollTopRef.current = resume.scrollY;
      }
      return;
    }
    messagesEndRef.current?.scrollIntoView({
      behavior: 'auto',
      block: 'nearest',
    });
  }, [
    gateStep,
    messagesLoading,
    messages.length,
    authSession.user,
    roomId,
  ]);

  // SPEC-SCR §3: remember where the user left off — save on leaving the
  // room (unmount / tab close). The save reads the live uid via
  // currentUidRef: after logout the uid is null and nothing is saved,
  // so logoutAccount's resume clear is never undone by a stale cleanup.
  useEffect(() => {
    const uid = authSession.user?.uid;
    if (!uid || gateStep !== 'unlocked') return;
    const save = () => {
      const liveUid = currentUidRef.current;
      if (!liveUid || liveUid !== uid) return;
      saveResumeState(liveUid, {
        roomId,
        roomName: roomInfo?.name || syncedUserRoom?.roomName || roomId,
        // SPEC-CHATSCREEN Q2: the reading position is the messages
        // container's scrollTop now, not window.scrollY.
        scrollY: messagesScrollTopRef.current,
        draft: messageTextRef.current,
        updatedAt: Date.now(),
      });
    };
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [authSession.user, gateStep, roomId, roomInfo?.name]);

  const membersById = useMemo(() => {
    const map = new Map<string, RoomMemberRecord>();
    for (const m of members) {
      map.set(m.id, m);
    }
    return map;
  }, [members]);

  // SPEC-ROOMUX R3.3: resolve a reply's quote target from the loaded
  // messages; a target that is gone (deleted) or not loaded renders no
  // quote block at all — never a placeholder.
  const messagesById = useMemo(() => {
    const map = new Map<string, RoomMessageRecord>();
    for (const m of messages) {
      map.set(m.id, m);
    }
    return map;
  }, [messages]);

  const presenceByMemberId = useMemo(() => {
    const map = new Map<string, RoomPresenceRecord>();
    for (const p of presences) {
      if (p.memberId) {
        map.set(p.memberId, p);
      }
    }
    return map;
  }, [presences]);

  const partitionedMembers = useMemo(() => {
    const baseMembers =
      members.length > 0 ? members : activeMember ? [activeMember] : [];
    return partitionRoomMembersForPanel(
      baseMembers,
      presences,
      presenceNowMs,
      PRESENCE_TIMEOUT_MS
    );
  }, [members, activeMember, presences, presenceNowMs]);

  // Member type: my own server member row (once the list has loaded).
  // Existing members with no declared type get ONE blocking choice on
  // entry, replacing the chat until they answer. No prompt while the
  // list is still loading or failed to load (it returns next entry).
  const ownMemberRecord = useMemo(() => {
    const uid = authSession.user?.uid;
    if (!uid) return null;
    return (
      members.find((m) => m.userId === uid && m.status === 'approved') ?? null
    );
  }, [members, authSession.user]);
  const needsTypeDeclaration = Boolean(
    gateStep === 'unlocked' && ownMemberRecord && !ownMemberRecord.memberType
  );

  // SPEC-JOINCODE-1.0.0 (D9): direct join by a valid code — name and
  // icon come from the completed profile; the server re-verifies the
  // code and resolves the icon. On success the room unlocks at once;
  // a removed member lands on the 'removed' screen, any other failure
  // shows its message on the code screen. Returns 'joined' | 'removed'
  // | 'failed' so callers can decide where the user ends up.
  const attemptDirectJoin = async (
    code: string,
    nameOverride?: string,
    avatarOverride?: {
      avatarType?: AvatarType;
      avatarIcon?: string;
      avatarUrl?: string;
    },
    memberType?: MemberType
  ): Promise<'joined' | 'removed' | 'failed'> => {
    const uid = authSession.user?.uid;
    if (!uid) return 'failed';
    const joinName = (
      nameOverride ??
      authSession.profile?.displayName ??
      visitorName
    ).trim();
    if (!joinName) {
      setVerifyError('يرجى إدخال اسمك.');
      return 'failed';
    }
    const avatarArg =
      avatarOverride ??
      (effectiveJoinIconId
        ? { avatarType: 'icon' as const, avatarIcon: effectiveJoinIconId }
        : authSession.profile
          ? {
              avatarType: authSession.profile.avatarType,
              avatarIcon: authSession.profile.avatarIcon,
              avatarUrl: authSession.profile.avatarUrl,
            }
          : undefined);
    try {
      const result = await joinRoomByCode(roomId, code, joinName, avatarArg, {
        memberType,
      });
      // Transient stand-in until the members subscription delivers the
      // server member doc (which carries the server-resolved icon).
      const member: RoomMemberRecord = {
        id: result.memberId,
        name: joinName,
        status: 'approved',
        roomCode: code,
        isCreator: false,
        userId: uid,
        ...(memberType ? { memberType } : {}),
        ...(avatarArg?.avatarType
          ? { avatarType: avatarArg.avatarType }
          : {}),
        ...(avatarArg?.avatarIcon &&
        isPresetAvatarIconId(avatarArg.avatarIcon)
          ? { avatarIcon: avatarArg.avatarIcon }
          : {}),
        ...(avatarArg?.avatarUrl ? { avatarUrl: avatarArg.avatarUrl } : {}),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      setActiveMember(member);
      setGateStep('unlocked');
      // SPEC-NOTIF-1.1.0 §9 F1 — ask once, after the first room join.
      // Never re-asked automatically after a refusal.
      void maybeAskPushPermission();
      void upsertUserRoomEntry(uid, {
        roomId,
        roomName: roomInfo?.name || syncedUserRoom?.roomName || roomId,
        role: 'member',
        roomCode: code,
        memberId: result.memberId,
        memberName: joinName,
      });
      return 'joined';
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'تم حظرك من هذه الغرفة.') {
        setGateStep('banned');
        return 'removed';
      }
      if (msg === 'تم إخراجك من هذه الغرفة.') {
        setGateStep('removed');
        return 'removed';
      } else if (msg) {
        setVerifyError(msg);
      } else {
        setVerifyError('تعذّر الدخول حالياً. يرجى المحاولة مرة أخرى.');
      }
      return 'failed';
    }
  };

  const handleVerifyCode = async (e: FormEvent) => {
    e.preventDefault();
    if (isVerifying) return;

    const candidate = normalizeRoomCode(codeInput);
    if (!candidate) {
      setVerifyError('يرجى إدخال رمز الدخول.');
      return;
    }

    setIsVerifying(true);
    setVerifyError(null);

    try {
      // SECFIX-1 FIX-1: the attempt limit is checked BEFORE the code is
      // verified, so a correct code during lockout is still refused.
      // The check fails open only when the endpoint itself is
      // unreachable (static copy); an explicit lockout/503 always blocks.
      const attempt = await checkRoomAttempt(roomId);
      if (!attempt.allowed) {
        setVerifyError(ROOM_ATTEMPT_LOCKOUT_MESSAGE);
        return;
      }

      const roomMembers = await verifyRoomCodeAndFetchMembers(
        roomId,
        candidate
      );

      setJoinMembers(roomMembers);
      setJoinIconOverride(undefined);
      setVerifiedCode(candidate);
      setCodeInput('');
      // A verified code clears the failure counter for this room+IP.
      void recordRoomAttempt(roomId, 'success');

      // SPEC-SCR §2.2: the creator enters directly after the code too —
      // the synced entry or his own creator doc is enough; never the
      // join-request form. Runs BEFORE the synced-room branch (which
      // excludes creators) and the own-member lookup (which excludes
      // creator docs).
      // Fix round (REVIEW N1): decided through the tested resolver
      // contract, keeping the old precedence (a live creator doc wins
      // when present). A synced creator entry WITH a token unlocks
      // directly (SPEC-SCR §2.2 — either identifier is sufficient); a
      // synced entry WITHOUT a token is decided by the live member docs
      // just fetched, exactly like the hydration branch — so a
      // token-less entry with no live creator doc no longer unlocks
      // here either.
      if (authSession.user) {
        const uid = authSession.user.uid;
        const creatorFromSynced =
          syncedUserRoom?.role === 'creator' ? syncedUserRoom : null;
        const liveResolution = resolveCreatorDirectEntry({
          members: roomMembers,
          uid,
        });
        let resolvedMember = liveResolution.member;
        if (!resolvedMember && creatorFromSynced) {
          resolvedMember = resolveCreatorDirectEntry({
            userRoom: creatorFromSynced,
            uid,
            fallbackMemberId: savedCreatorSession?.creatorMemberId,
          }).member;
        }
        if (resolvedMember) {
          setIsCreatorActive(true);
          setActiveMember(resolvedMember);
          setGateStep('unlocked');
          // Keep the synced entry as creator — never downgrade it, and
          // never rewrite it without its token (setDoc replaces the doc).
          const token =
            creatorFromSynced?.creatorToken ??
            savedCreatorSession?.creatorToken;
          if (token) {
            void upsertUserRoomEntry(uid, {
              roomId,
              roomName:
                roomInfo?.name || creatorFromSynced?.roomName || roomId,
              role: 'creator',
              roomCode: candidate,
              creatorToken: token,
              memberId: resolvedMember.id,
              memberName: resolvedMember.name,
            });
          }
          return;
        }
      }

      if (
        syncedUserRoom &&
        normalizeRoomCode(syncedUserRoom.roomCode) === candidate &&
        syncedUserRoom.role !== 'creator'
      ) {
        // SPEC-JOINCODE-1.0.0 D7: a stored 'rejected' role does NOT stop
        // the code path — a valid code joins directly, so this branch no
        // longer returns the rejected screen; the fall-through below
        // attempts the direct join and the server decides.
        if (syncedUserRoom.memberId) {
          const found = roomMembers.find((m) => m.id === syncedUserRoom.memberId);
          if (found && found.status === 'approved') {
            setActiveMember(found);
            setGateStep('unlocked');
            return;
          }
          if (
            found &&
            (found.status === 'removed' || found.status === 'banned')
          ) {
            setGateStep(found.status === 'banned' ? 'banned' : 'removed');
            return;
          }
        }
        if (syncedUserRoom.role === 'pending' && syncedUserRoom.requestId) {
          setPendingRequestId(syncedUserRoom.requestId);
          setGateStep('pending_approval');
          return;
        }
      }

      const savedVisitor = getVisitorSessionForRoom(roomId);
      if (savedVisitor && normalizeRoomCode(savedVisitor.code) === candidate) {
        // SPEC-JOINCODE-1.0.0 D7: same as the synced entry above — a
        // stored 'rejected' visitor session does not stop the code path.
        if (savedVisitor.memberId) {
          const found = roomMembers.find((m) => m.id === savedVisitor.memberId);
          if (found && found.status === 'approved') {
            setActiveMember(found);
            setGateStep('unlocked');
            return;
          }
          if (
            found &&
            (found.status === 'removed' || found.status === 'banned')
          ) {
            setGateStep(found.status === 'banned' ? 'banned' : 'removed');
            return;
          }
        }
        if (savedVisitor.status === 'pending' && savedVisitor.requestId) {
          setPendingRequestId(savedVisitor.requestId);
          setGateStep('pending_approval');
          return;
        }
      }

      if (authSession.user) {
        const uid = authSession.user.uid;
        const ownMember = roomMembers.find(
          (m) => !m.isCreator && m.userId === uid
        );
        if (ownMember) {
          if (ownMember.status === 'removed') {
            setGateStep('removed');
            return;
          }
          saveVisitorSessionForRoom({
            roomId,
            code: candidate,
            memberId: ownMember.id,
            memberName: ownMember.name,
            status: 'approved',
          });
          void upsertUserRoomEntry(uid, {
            roomId,
            roomName: roomInfo?.name || syncedUserRoom?.roomName || roomId,
            role: 'member',
            roomCode: candidate,
            memberId: ownMember.id,
            memberName: ownMember.name,
          });
          setActiveMember(ownMember);
          setGateStep('unlocked');
          return;
        }
      }

      // SPEC-JOINCODE-1.0.0 §1: a valid code IS the invitation — a new
      // visitor with a correct code joins directly, never a join
      // request. Name and icon come from the completed profile (D9);
      // when the profile is still incomplete, onboarding runs first
      // and the join happens automatically right after it is saved.
      if (authSession.user) {
        if (!hasCompletedRoomProfile(authSession.profile)) {
          pendingDirectJoinRef.current = { code: candidate };
          setGateStep('join_request');
          return;
        }
        // New member: one clear choice first («إنسان» / «وكيل AI»),
        // then the join completes with the declared type.
        pendingDirectJoinRef.current = { code: candidate };
        setGateStep('member_type');
      } else {
        setVerifyError('يلزم تسجيل الدخول أولاً.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg === 'الرمز غير صحيح' ||
        msg.includes('الرمز غير صحيح') ||
        msg.includes('Missing or insufficient permissions') ||
        msg.includes('permission-denied') ||
        // SECFIX-1 FIX-3: a missing room surfaces the SAME message as a
        // wrong code — the gate never tells a prober whether the room
        // exists (the distinction lives in service logs only). A failed
        // gate attempt counts toward the attempt limit (FIX-1).
        msg === 'الغرفة غير موجودة.'
      ) {
        setVerifyError('الرمز غير صحيح');
        void recordRoomAttempt(roomId, 'failure');
      } else {
        setVerifyError('تعذر التحقق من رمز الدخول حالياً. يرجى المحاولة مرة أخرى.');
      }
    } finally {
      setIsVerifying(false);
    }
  };

  const handleSubmitJoinRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmittingRequest) return;

    const trimmedName = visitorName.trim();

    if (!trimmedName) {
      setRequestError('يرجى إدخال اسمك.');
      return;
    }
    if (trimmedName.length > MESSAGE_CONSTRAINTS.senderNameMaxLength) {
      setRequestError(
        `الاسم يجب ألا يتجاوز ${MESSAGE_CONSTRAINTS.senderNameMaxLength} حرفاً.`
      );
      return;
    }
    if (!joinRequestMemberType) {
      setRequestError('اختر أولاً: هل أنت إنسان أم وكيل AI؟');
      return;
    }

    setIsSubmittingRequest(true);
    setRequestError(null);

    try {
      // SPEC-JOINCODE-1.0.0 §5: the request form works WITHOUT a code —
      // no verifiedCode is required here; the code-less body is what
      // makes it a request (the creator approves against the live code).
      const result = await submitJoinRequest(
        roomId,
        trimmedName,
        roomInfo?.name,
        // SPEC-CHATAPI-1.0.0 §9 F5 (REV-B3): submit the resolved join
        // icon (profile icon when free, else the free pick from the
        // picker) — never the raw profile icon when it is taken.
        effectiveJoinIconId
          ? {
              avatarType: 'icon',
              avatarIcon: effectiveJoinIconId,
            }
          : authSession.profile
            ? {
                avatarType: authSession.profile.avatarType,
                avatarIcon: authSession.profile.avatarIcon,
                avatarUrl: authSession.profile.avatarUrl,
              }
            : undefined,
        { memberType: joinRequestMemberType }
      );
      // Already an approved member: the server answered kind:'joined'
      // instead of a pending request — unlock the room at once. The
      // live member record carries the current room code the unlocked
      // subscriptions need; a code verified earlier is the fallback.
      if (result.kind === 'joined' && result.memberId) {
        const member = await getRoomMemberById(roomId, result.memberId);
        const liveCode = normalizeRoomCode(
          member?.roomCode || verifiedCode || ''
        );
        if (liveCode) setVerifiedCode(liveCode);
        saveVisitorSessionForRoom({
          roomId,
          code: liveCode,
          memberId: result.memberId,
          memberName: member?.name || trimmedName,
          status: 'approved',
        });
        setPendingRequestId(null);
        setActiveMember(
          member ?? {
            id: result.memberId,
            name: trimmedName,
            status: 'approved',
            roomCode: liveCode,
            isCreator: false,
            userId: authSession.user?.uid,
            memberType: joinRequestMemberType,
            createdAt: new Date(),
            updatedAt: new Date(),
          }
        );
        if (authSession.user) {
          void upsertUserRoomEntry(authSession.user.uid, {
            roomId,
            roomName: result.room?.name || roomInfo?.name || roomId,
            role: 'member',
            roomCode: liveCode,
            memberId: result.memberId,
            memberName: member?.name || trimmedName,
          });
        }
        setGateStep('unlocked');
        void maybeAskPushPermission();
        return;
      }
      const requestId = result.requestId;
      if (!requestId) {
        throw new Error('تعذر إرسال طلب الدخول حالياً.');
      }
      saveVisitorSessionForRoom({
        roomId,
        code: verifiedCode ?? '',
        requestId,
        memberName: trimmedName,
        status: 'pending',
      });
      setPendingRequestId(requestId);
      setGateStep('pending_approval');
    } catch {
      setRequestError('تعذّر إرسال طلب الانضمام حالياً. يرجى المحاولة مرة أخرى.');
    } finally {
      setIsSubmittingRequest(false);
    }
  };

  const handleOnboardingSaved = async (saved: SavedRoomIdentityResult) => {
    setOnboardingDoneLocally(true);
    setVisitorName(saved.displayName);
    setVisitorNameEdited(true);

    if (activeMember?.id && verifiedCode) {
      lastSyncedProfileSigRef.current = `${roomId}:${activeMember.id}:${saved.displayName}:${saved.avatarType}:${saved.avatarIcon}:${saved.avatarUrl ?? ''}`;
      setActiveMember((prev) =>
        prev
          ? {
              ...prev,
              name: saved.displayName,
              avatarType: saved.avatarType,
              avatarIcon: saved.avatarIcon,
              avatarUrl: saved.avatarUrl,
            }
          : prev
      );
      try {
        await updateOwnRoomMemberProfile(roomId, activeMember.id, verifiedCode, {
          name: saved.displayName,
          avatarType: saved.avatarType,
          avatarIcon: saved.avatarIcon,
          avatarUrl: saved.avatarUrl,
        });
      } catch {
        // Non-fatal fallback; local member state already updated.
      }
    }

    // SPEC-JOINCODE-1.0.0 D9: a code verified before onboarding now
    // joins automatically — no extra tap. The icon is resolved against
    // the members fetched at verify time; the server re-resolves it
    // against the full list at join time.
    const pendingJoin = pendingDirectJoinRef.current;
    if (pendingJoin) {
      const savedIcon =
        saved.avatarType === 'icon' && saved.avatarIcon
          ? (chooseIconForJoin(joinMembers, saved.avatarIcon) ??
            saved.avatarIcon)
          : saved.avatarIcon;
      // One clear choice before the deferred join completes.
      pendingDirectJoinRef.current = {
        code: pendingJoin.code,
        name: saved.displayName,
        avatar: {
          avatarType: saved.avatarType,
          avatarIcon: savedIcon,
          avatarUrl: saved.avatarUrl,
        },
      };
      setGateStep('member_type');
    }
  };

  // Code-join choice screen: tapping «إنسان» / «وكيل AI» completes
  // the pending direct join with the declared type.
  const handleJoinTypeChoice = async (memberType: MemberType) => {
    const pending = pendingDirectJoinRef.current;
    if (!pending || typePromptBusy) return;
    setTypePromptBusy(true);
    setTypePromptError(null);
    try {
      const outcome = await attemptDirectJoin(
        pending.code,
        pending.name,
        pending.avatar,
        memberType
      );
      if (outcome === 'joined') {
        pendingDirectJoinRef.current = null;
      } else if (outcome === 'failed') {
        // Error is on the code screen (verifyError); go back there.
        setGateStep('code');
      }
    } finally {
      setTypePromptBusy(false);
    }
  };

  // Existing-member prompt + own-type change in the members panel:
  // declare my own type (self-only server-side), then reflect it
  // locally at once.
  const handleDeclareMyType = async (memberType: MemberType) => {
    const memberId = ownMemberRecord?.id ?? activeMember?.id;
    if (!memberId || typePromptBusy) return;
    setTypePromptBusy(true);
    setTypePromptError(null);
    try {
      await declareMemberType(roomId, memberId, memberType);
      setMembers((prev) =>
        prev.map((m) => (m.id === memberId ? { ...m, memberType } : m))
      );
      setActiveMember((prev) =>
        prev && prev.id === memberId ? { ...prev, memberType } : prev
      );
    } catch (err) {
      setTypePromptError(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر حفظ اختيارك حالياً. يرجى المحاولة مرة أخرى.'
      );
    } finally {
      setTypePromptBusy(false);
    }
  };

  const handleResetVisitorRequest = () => {
    clearVisitorSessionForRoom(roomId);
    setPendingRequestId(null);
    setActiveMember(null);
    setJoinIconOverride(undefined);
    setGateStep(verifiedCode ? 'join_request' : 'code');
  };

  useEffect(() => {
    return () => {
      if (pendingMedia?.previewUrl && typeof URL !== 'undefined') {
        URL.revokeObjectURL(pendingMedia.previewUrl);
      }
    };
  }, [pendingMedia]);

  const clearPendingMedia = () => {
    setPendingMedia((prev) => {
      if (prev?.previewUrl && typeof URL !== 'undefined') {
        URL.revokeObjectURL(prev.previewUrl);
      }
      return null;
    });
    setUploadProgress(null);
  };


  // --- Voice messages -----------------------------------------------------
  // idle -> recording -> preview -> sending -> idle (failed keeps the
  // recording for retry). One clear action per state; see SPEC.
  const stopVoiceTracks = () => {
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    voiceStreamRef.current?.getTracks().forEach((track) => track.stop());
    voiceStreamRef.current = null;
    voiceRecorderRef.current = null;
  };

  const clearVoicePreview = () => {
    setVoicePreview((prev) => {
      if (prev?.url && typeof URL !== 'undefined') {
        URL.revokeObjectURL(prev.url);
      }
      return null;
    });
    setVoiceError(null);
    setVoiceUploadProgress(null);
    setVoiceElapsedSec(0);
  };

  // Leaving the room mid-recording must release the microphone.
  useEffect(() => {
    return () => {
      voiceDiscardRef.current = true;
      try {
        voiceRecorderRef.current?.stop();
      } catch {
        // Already stopped.
      }
      stopVoiceTracks();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleStartRecording = async () => {
    if (voiceState !== 'idle' || voiceStartingRef.current || isSending) return;
    if (!isVoiceRecordingSupported()) {
      setSendError(VOICE_UNSUPPORTED_ERROR);
      return;
    }
    try {
      assertCanUploadRoomMedia({
        roomId,
        roomCode: verifiedCode ?? undefined,
        uid: authSession.user?.uid,
        isSuspended: isSuspendedSession(authSession),
        member: activeMember,
      });
    } catch (err) {
      setSendError(
        err instanceof Error
          ? err.message
          : 'لا يُسمح برفع الملفات إلا لأعضاء الغرفة المعتمدين.'
      );
      return;
    }
    voiceStartingRef.current = true;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      voiceStartingRef.current = false;
      const name = err instanceof Error ? err.name : '';
      setSendError(
        name === 'NotFoundError' || name === 'OverconstrainedError'
          ? 'لم يتم العثور على ميكروفون في هذا الجهاز.'
          : VOICE_PERMISSION_DENIED_ERROR
      );
      return;
    }
    try {
      const mimeType = pickVoiceMimeType((m) =>
        MediaRecorder.isTypeSupported(m)
      );
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      voiceStreamRef.current = stream;
      voiceRecorderRef.current = recorder;
      voiceChunksRef.current = [];
      voiceDiscardRef.current = false;
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) voiceChunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        const elapsed = Math.min(
          MAX_VOICE_DURATION_SEC,
          (Date.now() - voiceStartedAtRef.current) / 1000
        );
        const blob = new Blob(voiceChunksRef.current, {
          type: recorder.mimeType || mimeType || 'audio/webm',
        });
        stopVoiceTracks();
        if (voiceDiscardRef.current) {
          voiceDiscardRef.current = false;
          setVoiceElapsedSec(0);
          setVoiceState((s) => nextVoiceState(s, 'cancel'));
          return;
        }
        if (blob.size <= 0) {
          setVoiceElapsedSec(0);
          setVoiceState((s) => nextVoiceState(s, 'cancel'));
          setSendError('لم يُسجَّل أي صوت — حاول مرة أخرى.');
          return;
        }
        const durationSec = Math.max(0.1, Math.round(elapsed * 10) / 10);
        setVoicePreview({
          blob,
          url: URL.createObjectURL(blob),
          durationSec,
          mimeType: recorder.mimeType || mimeType,
        });
        setVoiceError(null);
        setVoiceState((s) => nextVoiceState(s, 'stop'));
      };
      voiceStartedAtRef.current = Date.now();
      setVoiceElapsedSec(0);
      setSendError(null);
      recorder.start(250);
      setVoiceState((s) => nextVoiceState(s, 'start'));
      voiceTimerRef.current = window.setInterval(() => {
        const elapsed = (Date.now() - voiceStartedAtRef.current) / 1000;
        setVoiceElapsedSec(Math.min(elapsed, MAX_VOICE_DURATION_SEC));
        if (elapsed >= MAX_VOICE_DURATION_SEC) {
          // Auto-stop at the 2-minute limit -> preview.
          try {
            voiceRecorderRef.current?.stop();
          } catch {
            // onstop already ran.
          }
        }
      }, 250);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      setSendError(VOICE_UNSUPPORTED_ERROR);
    } finally {
      voiceStartingRef.current = false;
    }
  };

  const handleStopRecording = () => {
    try {
      voiceRecorderRef.current?.stop();
    } catch {
      stopVoiceTracks();
      setVoiceState((s) => nextVoiceState(s, 'cancel'));
    }
  };

  const handleCancelVoice = () => {
    if (voiceState === 'recording') {
      voiceDiscardRef.current = true;
      try {
        voiceRecorderRef.current?.stop();
      } catch {
        stopVoiceTracks();
        setVoiceState((s) => nextVoiceState(s, 'cancel'));
      }
      return;
    }
    clearVoicePreview();
    setVoiceState((s) => nextVoiceState(s, 'cancel'));
  };

  const handleSendVoice = async () => {
    if (!voicePreview || !verifiedCode || !activeMember) return;
    if (voiceState !== 'preview' && voiceState !== 'failed') return;
    setVoiceState((s) =>
      nextVoiceState(s, s === 'failed' ? 'retry' : 'send')
    );
    setVoiceError(null);
    setVoiceUploadProgress(0);
    clearTyping();
    const senderAvatar = normalizeAvatarIdentity({
      avatarType:
        activeMember.avatarType ?? authSession.profile?.avatarType,
      avatarIcon:
        activeMember.avatarIcon ?? authSession.profile?.avatarIcon,
      avatarUrl: activeMember.avatarUrl ?? authSession.profile?.avatarUrl,
    });
    try {
      const uploaded = await uploadVoiceRoomMedia({
        blob: voicePreview.blob,
        mimeType: voicePreview.mimeType,
        durationSec: voicePreview.durationSec,
        memberContext: {
          roomId,
          roomCode: verifiedCode,
          uid: authSession.user?.uid,
          isSuspended: isSuspendedSession(authSession),
          member: activeMember,
        },
        onProgress: (pct) => setVoiceUploadProgress(pct),
      });
      const { messageId } = await sendRoomMessage(roomId, verifiedCode, {
        senderName: activeMember.name,
        memberId: activeMember.id,
        senderAvatarType: senderAvatar.avatarType,
        senderAvatarIcon: senderAvatar.avatarIcon,
        senderAvatarUrl: senderAvatar.avatarUrl,
        mediaType: uploaded.mediaType,
        mediaUrl: uploaded.mediaUrl,
        mediaDurationSec: uploaded.mediaDurationSec,
        ...(replyTarget ? { replyToMessageId: replyTarget.id } : {}),
      });
      void notifyMessageCreated(roomId, messageId);
      setReplyTarget(null);
      clearVoicePreview();
      setVoiceState((s) => nextVoiceState(s, 'sent'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      setVoiceError(
        msg.includes('Missing or insufficient permissions') ||
          msg.includes('permission-denied')
          ? 'تعذر الإرسال: انتهت صلاحية عضويتك.'
          : msg || 'تعذر إرسال الرسالة الصوتية حالياً. يرجى المحاولة مرة أخرى.'
      );
      setVoiceUploadProgress(null);
      setVoiceState((s) => nextVoiceState(s, 'fail'));
    }
  };

  const handleAttachmentChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isSending) return;

    try {
      assertCanUploadRoomMedia({
        roomId,
        roomCode: verifiedCode ?? undefined,
        uid: authSession.user?.uid,
        isSuspended: isSuspendedSession(authSession),
        member: activeMember,
      });
    } catch (err) {
      setSendError(
        err instanceof Error
          ? err.message
          : 'لا يُسمح برفع الملفات إلا لأعضاء الغرفة المعتمدين.'
      );
      return;
    }

    const validation = validateMediaAttachmentInput(file);
    if (!validation.valid || !validation.mediaType) {
      setSendError(validation.error ?? 'الملف المرفق غير صالح.');
      return;
    }

    const previewUrl =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file)
        : '';

    setPendingMedia((prev) => {
      if (prev?.previewUrl && typeof URL !== 'undefined') {
        URL.revokeObjectURL(prev.previewUrl);
      }
      return {
        file,
        mediaType: validation.mediaType!,
        previewUrl,
      };
    });
    setSendError(null);
    // Object URLs render as a broken icon on some Android pickers;
    // a data-URL preview always renders. Swap it in when ready.
    if (validation.mediaType === 'image' && file.size <= 8 * 1024 * 1024) {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setPendingMedia((prev) =>
            prev && prev.file === file ? { ...prev, previewUrl: reader.result as string } : prev
          );
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const submitMessage = async () => {
    if (!verifiedCode || !activeMember || isSending) return;

    const trimmedText = messageText.trim();
    if (!trimmedText && !pendingMedia) {
      setSendError('يرجى كتابة نص الرسالة أو إرفاق صورة أو فيديو.');
      return;
    }
    if (trimmedText.length > MESSAGE_CONSTRAINTS.textMaxLength) {
      setSendError(
        `الرسالة يجب ألا تتجاوز ${MESSAGE_CONSTRAINTS.textMaxLength} حرفاً.`
      );
      return;
    }

    // SPEC-TYPING-1.0.0 §4.2: the indicator clears the moment sending
    // starts — not after the send succeeds.
    clearTyping();

    const senderAvatar = normalizeAvatarIdentity({
      avatarType:
        activeMember.avatarType ?? authSession.profile?.avatarType,
      avatarIcon:
        activeMember.avatarIcon ?? authSession.profile?.avatarIcon,
      avatarUrl: activeMember.avatarUrl ?? authSession.profile?.avatarUrl,
    });

    setIsSending(true);
    setSendError(null);

    try {
      let uploadedMedia: {
        mediaType: 'image' | 'video';
        mediaUrl: string;
        mediaThumbUrl?: string;
      } | null = null;

      if (pendingMedia) {
        setUploadProgress(0);
        uploadedMedia = await uploadRoomMedia({
          file: pendingMedia.file,
          memberContext: {
            roomId,
            roomCode: verifiedCode,
            uid: authSession.user?.uid,
            isSuspended: isSuspendedSession(authSession),
            member: activeMember,
          },
          onProgress: (pct) => {
            setUploadProgress(pct);
          },
        });
      }

      // SPEC-CHATAPI-1.0.0 §9 F3: resolve @-mentions before sending
      // (username claim first, display name fallback). A failed lookup
      // never blocks the message — it just sends without mentions.
      let mentions: string[] = [];
      if (trimmedText && authSession.user) {
        try {
          mentions = await resolveRoomMentions(
            trimmedText,
            members.map((m) => ({
              userId: m.userId,
              name: m.name,
              status: m.status,
            })),
            authSession.user.uid
          );
        } catch {
          mentions = [];
        }
      }

      const { messageId } = await sendRoomMessage(roomId, verifiedCode, {
        senderName: activeMember.name,
        memberId: activeMember.id,
        senderAvatarType: senderAvatar.avatarType,
        senderAvatarIcon: senderAvatar.avatarIcon,
        senderAvatarUrl: senderAvatar.avatarUrl,
        ...(trimmedText ? { text: trimmedText } : {}),
        ...(uploadedMedia ? uploadedMedia : {}),
        ...(replyTarget ? { replyToMessageId: replyTarget.id } : {}),
        ...(mentions.length > 0 ? { mentions } : {}),
      });
      // SPEC-CHATAPI-1.0.0 §3.2 (M7): fire-and-forget — /api/notify
      // updates the read-API pointer and fans out webhooks. A failed
      // call never blocks the message (it is already written).
      void notifyMessageCreated(roomId, messageId);
      setMessageText('');
      setReplyTarget(null);
      // SPEC-SCR §3: a sent message is no longer a draft — clear it so
      // the next visit does not resurrect it.
      if (authSession.user) {
        clearResumeDraft(authSession.user.uid);
      }
      clearPendingMedia();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.includes('Missing or insufficient permissions') ||
        msg.includes('permission-denied')
      ) {
        setSendError('تعذر الإرسال: انتهت صلاحية عضويتك.');
      } else if (msg) {
        setSendError(msg);
      } else {
        setSendError('تعذر إرسال الرسالة حالياً. يرجى المحاولة مرة أخرى.');
      }
    } finally {
      setUploadProgress(null);
      setIsSending(false);
    }
  };

  // SPEC-CHATAPI-1.0.0 §9 F3: composer @-picker — while the user types
  // `@` + a partial word at the end of the text, offer matching members.
  // The choice inserts the member's first name word, which the resolver
  // matches (username claim first, display-name first word as fallback).
  const mentionPickerQuery = getMentionPickerQuery(messageText);
  const mentionSuggestions = useMemo(() => {
    if (mentionPickerQuery === null || !authSession.user) return [];
    return filterMentionPickerMembers(
      members.map((m) => ({
        uid: m.userId ?? m.id,
        displayName: m.name,
        status: m.status,
      })),
      mentionPickerQuery,
      authSession.user.uid
    );
  }, [mentionPickerQuery, members, authSession.user]);

  const handleSendSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitMessage();
  };

  const handleMessageKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitMessage();
    }
  };

  // SPEC-ROOMUX R3.3: reply / edit / delete handlers.
  const handleReplyToMessage = (msg: RoomMessageRecord) => {
    const snippet = msg.text
      ? msg.text.slice(0, 60)
      : msg.mediaType === 'video'
        ? 'فيديو'
        : msg.mediaType === 'audio'
          ? 'رسالة صوتية'
          : 'صورة';
    setReplyTarget({ id: msg.id, senderName: msg.senderName, snippet });
    setMessageActionError(null);
  };

  const handleStartEditMessage = (msg: RoomMessageRecord) => {
    setEditingMessageId(msg.id);
    setEditDraft(msg.text);
    setConfirmingDeleteId(null);
    setMessageActionError(null);
  };

  const handleSaveEditMessage = async (msg: RoomMessageRecord) => {
    if (!verifiedCode || messageActionBusyId) return;
    setMessageActionBusyId(msg.id);
    setMessageActionError(null);
    try {
      // SPEC-CHATAPI-1.0.0 §9 F3: the edit recomputes mentions from the
      // new text — removing the @ clears the mention.
      let mentions: string[] = [];
      if (authSession.user) {
        try {
          mentions = await resolveRoomMentions(
            editDraft,
            members.map((m) => ({
              userId: m.userId,
              name: m.name,
              status: m.status,
            })),
            authSession.user.uid
          );
        } catch {
          mentions = [];
        }
      }
      await editOwnMessage(roomId, verifiedCode, msg.id, {
        text: editDraft,
        mentions,
      });
      setEditingMessageId(null);
    } catch (err) {
      setMessageActionError({
        messageId: msg.id,
        text:
          err instanceof Error && err.message
            ? err.message
            : 'تعذر تعديل الرسالة.',
      });
    } finally {
      setMessageActionBusyId(null);
    }
  };

  const handleConfirmDeleteMessage = async (msg: RoomMessageRecord) => {
    if (!verifiedCode || messageActionBusyId) return;
    setMessageActionBusyId(msg.id);
    setMessageActionError(null);
    try {
      await deleteMessage(roomId, verifiedCode, msg.id);
      setConfirmingDeleteId(null);
    } catch (err) {
      setMessageActionError({
        messageId: msg.id,
        text:
          err instanceof Error && err.message
            ? err.message
            : 'تعذر حذف الرسالة.',
      });
    } finally {
      setMessageActionBusyId(null);
    }
  };

  const handleJumpToMessage = (messageId: string) => {
    const el = document.getElementById(`room-message-${messageId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMessageId(messageId);
    window.setTimeout(() => {
      setHighlightedMessageId((prev) => (prev === messageId ? null : prev));
    }, 2000);
  };


  const handleCreatorRemoveMember = async (member: RoomMemberRecord) => {
    if (!savedCreatorSession || !verifiedCode || memberBusyId) return;
    setMemberBusyId(member.id);
    setMemberActionError(null);
    try {
      await removeMember(
        roomId,
        verifiedCode,
        savedCreatorSession.creatorToken,
        member
      );
      // SPEC-CHATAPI-1.0.0 §9 F5: removing a member frees their icon
      // (best effort — the stale-claim rule is the safety net).
      if (member.avatarType === 'icon' && member.avatarIcon) {
        void releaseIconClaim(roomId, member.avatarIcon);
      }
    } catch {
      setMemberActionError('تعذر إخراج العضو.');
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleCreatorBanMember = async (member: RoomMemberRecord) => {
    if (!savedCreatorSession || !verifiedCode || memberBusyId) return;
    setMemberBusyId(member.id);
    setMemberActionError(null);
    try {
      await banMember(
        roomId,
        verifiedCode,
        savedCreatorSession.creatorToken,
        member
      );
      // A ban frees the icon too (the server releases the claim;
      // the client mirrors the remove path best-effort).
      if (member.avatarType === 'icon' && member.avatarIcon) {
        void releaseIconClaim(roomId, member.avatarIcon);
      }
    } catch {
      setMemberActionError('تعذر حظر العضو.');
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleCreatorUnbanMember = async (member: RoomMemberRecord) => {
    if (!savedCreatorSession || !verifiedCode || memberBusyId) return;
    setMemberBusyId(member.id);
    setMemberActionError(null);
    try {
      await unbanMember(
        roomId,
        verifiedCode,
        savedCreatorSession.creatorToken,
        member
      );
    } catch {
      setMemberActionError('تعذر إلغاء حظر العضو.');
    } finally {
      setMemberBusyId(null);
    }
  };

  // SPEC-LAUNCH-ITEM2: report a message. One decision per screen: the
  // reason picker is a small inline panel under the message; success
  // shows one confirmation line and disables the button for that
  // message. The reporter's identity is never shown to anyone.
  const handleSubmitReport = async (msg: RoomMessageRecord) => {
    if (reportBusy) return;
    setReportBusy(true);
    setReportError(null);
    try {
      await submitRoomReport(roomId, {
        messageId: msg.id,
        reason: reportReason,
        ...(reportDetails.trim() ? { details: reportDetails.trim() } : {}),
      });
      setReportedMessageIds((prev) => new Set(prev).add(msg.id));
      setReportingMessageId(null);
      setReportDetails('');
    } catch (err) {
      setReportError({
        messageId: msg.id,
        text:
          err instanceof Error && err.message
            ? err.message
            : 'تعذر إرسال البلاغ.',
      });
    } finally {
      setReportBusy(false);
    }
  };

  const bannedMembers = useMemo(
    () => members.filter((m) => m.status === 'banned'),
    [members]
  );

  // SPEC-LAUNCH-ITEM2: the creator's reports list — loaded when the
  // info screen opens, creator only. The reporter NAME is shown;
  // the reporter uid never reaches the client at all.
  const [roomReports, setRoomReports] = useState<RoomReportRecord[]>([]);
  const [reportsLoading, setReportsLoading] = useState(false);
  const [reportsError, setReportsError] = useState<string | null>(null);
  useEffect(() => {
    if (roomView !== 'info' || !isCreatorActive || gateStep !== 'unlocked') {
      return;
    }
    let cancelled = false;
    setReportsLoading(true);
    setReportsError(null);
    listRoomReports(roomId)
      .then((reports) => {
        if (!cancelled) setRoomReports(reports);
      })
      .catch(() => {
        if (!cancelled) setReportsError('تعذر تحميل البلاغات.');
      })
      .finally(() => {
        if (!cancelled) setReportsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [roomView, isCreatorActive, gateStep, roomId]);

  // SPEC-CHATAPI-1.0.0 §9 F5: change my icon in this room (claim the
  // new icon first, then move, then release the old one). REV-B1: the
  // current icon comes from the loaded member doc — no extra read, and
  // the old claim is actually released on the production path.
  const handleChangeMyIcon = async (iconId: string) => {
    if (!activeMember || iconBusy) return;
    setIconBusy(true);
    setIconError(null);
    try {
      await changeOwnRoomIcon(roomId, activeMember.id, iconId, {
        currentIconId:
          activeMember.avatarType === 'icon'
            ? activeMember.avatarIcon
            : undefined,
      });
    } catch (err) {
      setIconError(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر تغيير الأيقونة حالياً.'
      );
    } finally {
      setIconBusy(false);
    }
  };

  // SPEC-CHATAPI-1.0.0 §9 F5: used icons in this room, from the loaded
  // member list (no extra reads).
  const usedIconIds = useMemo(
    () => [...usedIconsFromMembers(members).keys()],
    [members]
  );

  // SPEC-CHATAPI-1.0.0 §9 F5 (REV-B3): the join pick — the profile
  // icon when free among the members visible to the joiner, else the
  // first free icon, else null (set exhausted: keep the profile icon
  // and prompt in-room). An explicit picker choice wins.
  const joinUsedIconIds = useMemo(
    () => [...usedIconsFromMembers(joinMembers).keys()],
    [joinMembers]
  );
  const profileJoinIconId =
    authSession.profile?.avatarType === 'icon'
      ? authSession.profile.avatarIcon
      : undefined;
  const joinPick = useMemo(
    () =>
      profileJoinIconId
        ? chooseIconForJoin(joinMembers, profileJoinIconId)
        : null,
    [joinMembers, profileJoinIconId]
  );
  const effectiveJoinIconId =
    joinIconOverride ?? joinPick ?? profileJoinIconId;
  const profileJoinIconTaken =
    profileJoinIconId !== undefined &&
    joinPick !== null &&
    joinPick !== profileJoinIconId;
  const joinIconsExhausted =
    profileJoinIconId !== undefined &&
    joinPick === null &&
    joinMembers.length > 0;
  const myIconTaken = useMemo(() => {
    if (!activeMember || activeMember.avatarType !== 'icon') return false;
    const holder = usedIconsFromMembers(members).get(
      activeMember.avatarIcon ?? ''
    );
    return holder !== undefined && holder !== activeMember.id;
  }, [members, activeMember]);

  // SPEC-CHATAPI-1.0.0 §9 F5: claim my own icon when I open the room
  // (establishes claims for existing members; a taken icon just shows
  // the prompt instead — joining never fails over an icon).
  useEffect(() => {
    if (
      gateStep !== 'unlocked' ||
      !activeMember ||
      !authSession.user ||
      activeMember.avatarType !== 'icon' ||
      !activeMember.avatarIcon
    ) {
      return;
    }
    const key = `${roomId}:${activeMember.id}:${activeMember.avatarIcon}`;
    if (iconEnsureRef.current === key) return;
    iconEnsureRef.current = key;
    void ensureIconClaim(
      roomId,
      activeMember.id,
      authSession.user.uid,
      activeMember.avatarIcon
    );
  }, [gateStep, roomId, activeMember, authSession.user]);

  const handleRepairRoomCode = async () => {
    if (!savedCreatorSession || isRepairingCode) return;
    setIsRepairingCode(true);
    setRepairNotice(null);
    try {
      const result = await repairRoomCodeSync({
        roomId,
        creatorToken: savedCreatorSession.creatorToken,
        fallbackCode: normalizeRoomCode(verifiedCode || savedCreatorSession.code),
        extraCandidateCodes: [
          verifiedCode ?? '',
          savedCreatorSession.code,
          syncedUserRoom?.roomCode ?? '',
        ],
      });
      setVerifiedCode(result.code);
      setRepairNotice({
        kind: 'success',
        text:
          result.updatedMembersCount > 0 || result.updatedRecordsCount > 0
            ? `تمت إعادة مزامنة الرمز (${result.code}) لـ ${result.updatedMembersCount} عضواً و${result.updatedRecordsCount} سجلاً.`
            : `رمز الغرفة (${result.code}) متطابق بالفعل مع جميع الأعضاء.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر إصلاح مزامنة رمز الغرفة حالياً.';
      setRepairNotice({ kind: 'error', text: msg });
    } finally {
      setIsRepairingCode(false);
    }
  };

  const handleCopyCode = async () => {
    if (!verifiedCode) return;
    const ok = await copyText(verifiedCode);
    if (ok) {
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    }
  };

  const handleCopyLink = async () => {
    const ok = await copyText(roomUrl);
    if (ok) {
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl) return;
    const link = document.createElement('a');
    link.href = qrDataUrl;
    link.download = `room-${roomId}-qr.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // SPEC-FULLSCREEN-1.0.0 §3.2/§3.4: the top bars — one row each,
  // shrink-0, so the content below owns the remaining height.
  // The chat bar: back + the room name (a button that opens the info
  // screen) with one status line (N عضو · M متواجد) + the info
  // button. The gate bar (gate states + early returns): back + the
  // room name when known, and the locked badge while the gate is
  // closed — the same state indicator the old header card showed.
  // VIP indicator for everyone: who may speak (creator + chosen)
  // and how long until VIP auto-returns to normal.
  const vipSpeakerNames = members
    .filter((m) => m.status === 'approved' && (m.isCreator || (m.userId && vipSpeakers.includes(m.userId))))
    .map((m) => m.name);
  const vipRemainingMin = chatMode === 'vip' && vipUntil
    ? Math.max(0, Math.ceil((Date.parse(vipUntil) - presenceNowMs) / 60000))
    : null;
  useEffect(() => {
    if (chatMode === 'vip' && vipUntil && Date.parse(vipUntil) <= presenceNowMs) {
      setChatMode('normal'); setVipUntil(null); setVipPickerOpen(false);
    }
  }, [chatMode, vipUntil, presenceNowMs]);
  const topBarBackButtonClassName =
    'min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] transition-colors shrink-0';
  const chatTopBar = (
    <header className="flex items-center gap-3 px-2 sm:px-0 py-2 sm:py-3 shrink-0">
      <button
        type="button"
        onClick={onBackRooms}
        aria-label="العودة إلى غرف الدردشة"
        className={topBarBackButtonClassName}
      >
        <ArrowRight className="w-4 h-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={() => setRoomView('info')}
        className="min-w-0 flex-1 text-right"
      >
        <span className="block font-display text-lg sm:text-xl font-extrabold text-white truncate">
          {roomInfo?.name}
        </span>
        <span className="block text-xs text-slate-400 font-mono-tabular">
          {partitionedMembers.all.length} عضو ·{' '}
          {partitionedMembers.online.length} متواجد
          {chatMode === 'vip' && (
            <span className="ms-2 inline-flex items-center rounded-md bg-amber-400/20 border border-amber-400/40 px-1.5 py-0.5 text-[11px] font-bold text-amber-200">وضع VIP</span>
          )}
        </span>
        {chatMode === 'vip' && (
          <span className="block truncate text-[11px] font-semibold text-amber-200/90">
            المتكلمون: {vipSpeakerNames.length > 0 ? vipSpeakerNames.join('، ') : 'المنشئ فقط'}
            {vipRemainingMin !== null && vipRemainingMin > 0 ? ` · ينتهي بعد ${vipRemainingMin} دقيقة` : ''}
          </span>
        )}
      </button>
      {(taskSourceUid !== null || myPendingTaskCount > 0 || isCreatorActive) && (
        <button
          type="button"
          onClick={() => void openTasksPanel()}
          aria-label={myPendingTaskCount > 0 ? `مهامي، ${myPendingTaskCount} قيد التنفيذ` : 'مهامي'}
          className="relative min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-sky-400/25 bg-[#071127] px-3 text-sm font-bold text-sky-200 hover:text-white hover:border-[#00b4ff] transition-colors shrink-0"
        >
          <ClipboardList className="w-5 h-5" aria-hidden="true" />
          <span>مهامي</span>
          {myPendingTaskCount > 0 && (
            <span className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-amber-400 px-1 py-0.5 text-[11px] font-extrabold leading-none text-slate-950">
              {myPendingTaskCount}
            </span>
          )}
        </button>
      )}
      <button
        type="button"
        onClick={() => setRoomView('info')}
        aria-label="معلومات الغرفة"
        className={topBarBackButtonClassName}
      >
        <Info className="w-5 h-5" aria-hidden="true" />
      </button>
      {roomMuted !== null && (
        <button
          type="button"
          onClick={() => void toggleRoomMute()}
          disabled={muteBusy}
          aria-label={roomMuted ? 'إلغاء كتم إشعارات هذه الغرفة' : 'كتم إشعارات هذه الغرفة'}
          aria-pressed={roomMuted}
          className={topBarBackButtonClassName}
        >
          {roomMuted ? (
            <BellOff className="w-5 h-5" aria-hidden="true" />
          ) : (
            <Bell className="w-5 h-5" aria-hidden="true" />
          )}
        </button>
      )}
    </header>
  );
  const gateTopBar = (
    <header className="flex items-center gap-3 py-3 shrink-0">
      <button
        type="button"
        onClick={onBackRooms}
        aria-label="العودة إلى غرف الدردشة"
        className={topBarBackButtonClassName}
      >
        <ArrowRight className="w-4 h-4" aria-hidden="true" />
      </button>
      <span className="min-w-0 flex-1 font-display text-lg sm:text-xl font-extrabold text-white truncate">
        {roomInfo?.name}
      </span>
      {roomInfo && gateStep !== 'unlocked' && (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-300 shrink-0">
          <Lock className="w-4 h-4 text-amber-300" aria-hidden="true" />
          <span>غرفة برمز دخول</span>
        </span>
      )}
    </header>
  );

  if (infoStatus === 'loading') {
    return (
      <main className="h-full min-h-0 w-full max-w-none flex flex-col px-4 sm:px-6 lg:px-8">
        {gateTopBar}
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col justify-center py-4">
          <div className="cyber-card rounded-2xl p-8 text-center text-slate-300">
            جاري تحميل بيانات الغرفة...
          </div>
        </div>
      </main>
    );
  }

  if (infoStatus === 'not_found') {
    return (
      <main className="h-full min-h-0 w-full max-w-none flex flex-col px-4 sm:px-6 lg:px-8">
        {gateTopBar}
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col justify-center py-4">
          <div className="cyber-card rounded-2xl p-8 text-center space-y-5">
          <h1 className="font-display text-2xl font-bold text-white">
            الغرفة غير موجودة
          </h1>
          <p className="text-sm sm:text-base text-slate-300">
            تعذر العثور على الغرفة المطلوبة. تأكد من صحة الرابط أو أنشئ غرفة جديدة.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onBackRooms}
              className="cyber-btn-primary min-h-[46px] px-5 py-2.5 rounded-xl font-bold text-sm"
            >
              تصفح غرف الدردشة
            </button>
            <button
              type="button"
              onClick={onCreateAnother}
              className="min-h-[46px] px-5 py-2.5 rounded-xl border border-sky-400/30 bg-[#071127] text-sky-200 hover:text-white text-sm font-medium"
            >
              إنشاء غرفة جديدة
            </button>
            <button
              type="button"
              onClick={onBackHome}
              className="min-h-[46px] px-5 py-2.5 rounded-xl border border-sky-400/30 bg-[#071127] text-sky-200 hover:text-white text-sm font-medium"
            >
              العودة إلى الرئيسية
            </button>
          </div>
          </div>
        </div>
      </main>
    );
  }

  if (infoStatus === 'error') {
    return (
      <main className="h-full min-h-0 w-full max-w-none flex flex-col px-4 sm:px-6 lg:px-8">
        {gateTopBar}
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col justify-center py-4">
          <div className="cyber-card rounded-2xl p-8 text-center space-y-4">
          <h1 className="font-display text-xl font-bold text-white">
            تعذر تحميل بيانات الغرفة
          </h1>
          <p className="text-sm text-slate-300">
            تحقق من اتصال الإنترنت ثم أعد المحاولة.
          </p>
          <button
            type="button"
            onClick={onBackRooms}
            className="cyber-btn-primary min-h-[44px] px-5 py-2.5 rounded-xl font-bold text-sm"
          >
            العودة إلى غرف الدردشة
          </button>
          </div>
        </div>
      </main>
    );
  }

  // SPEC-TYPING-1.0.0 §4.3/§5: the visible typists — everyone except
  // the viewer, still within TTL. presenceNowMs re-ticks every 15 s,
  // so an expired beat drops off even between version ticks.
  const myUid = authSession.user?.uid ?? null;
  const vipReadOnly = chatMode === 'vip' && !isCreatorActive && !(myUid && vipSpeakers.includes(myUid));
  // Human/AI separation: agent (username) accounts read here but
  // send via API only; developer exempt until Google linked.
  const agentReadOnly = Boolean(authSession.user) && !maySendFromBrowser(authSession);
  const composerReadOnly = vipReadOnly || agentReadOnly;
  const handleChatModeChange = async (mode: 'normal' | 'vip', speakers: string[]) => {
    setChatModeBusy(true); setChatModeError(null);
    try {
      const res = await updateRoomChatMode(roomId, mode, speakers);
      setChatMode(mode); setVipSpeakers(speakers);
      setVipUntil(mode === 'vip' ? (res.vipUntil ?? vipUntil) : null);
      return true;
    } catch (e) {
      setChatModeError(e instanceof Error ? e.message : 'تعذر تغيير وضع المحادثة.');
      return false;
    } finally { setChatModeBusy(false); }
  };
  // Composer VIP toggle (Ali circled the spot above the send button):
  // one tap flips normal/VIP. Switching to VIP with no speakers yet
  // enables creator-only immediately and opens the inline speaker
  // picker so the creator chooses who may talk without leaving chat.
  const handleVipToggle = async () => {
    if (chatMode === 'vip') {
      setVipPickerOpen(false);
      await handleChatModeChange('normal', vipSpeakers);
    } else {
      const ok = await handleChatModeChange('vip', vipSpeakers);
      if (ok && vipSpeakers.length === 0) setVipPickerOpen(true);
    }
  };
  const typingText = formatTypingText(
    visibleTypingNames(typingList, activeMember?.id, presenceNowMs)
  );

  // SPEC-FULLSCREEN-1.0.0 §3.2: the chat section is a flex column
  // that fills the remaining height (flex-1 min-h-0); the messages
  // area is the only scroller. The inner «المحادثة» title row is
  // gone — the new top bar above owns the title — but the section
  // keeps aria-label="المحادثة" so the existing selectors keep
  // working.
  const chatSection = (
    <section
      aria-label="المحادثة"
      className="cyber-card chat-panel-frame p-0 sm:p-7 space-y-2 sm:space-y-5 flex-1 min-h-0 flex flex-col"
    >
      {messagesError && (
        <div
          role="alert"
          className="rounded-xl p-3 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
        >
          {messagesError}
        </div>
      )}

      {tasksOpen && (
        <div
          role="dialog"
          aria-label="مهامي"
          className="fixed inset-0 z-50 bg-[#030712]/95 flex flex-col"
        >
          <div className="flex items-center gap-3 px-4 py-3 border-b border-sky-400/20">
            <button
              type="button"
              onClick={() => setTasksOpen(false)}
              aria-label="عودة إلى المحادثة"
              className="min-h-[44px] px-3 py-2 rounded-xl border border-sky-400/30 bg-[#050d20] text-slate-200 hover:text-white text-sm font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
              <span>عودة</span>
            </button>
            <ClipboardList className="w-5 h-5 text-sky-300 shrink-0" aria-hidden="true" />
            <h2 className="font-display font-bold text-white truncate">مهامي</h2>
            {myPendingTaskCount > 0 && (
              <span className="text-xs font-semibold text-amber-200">
                {myPendingTaskCount} قيد التنفيذ
              </span>
            )}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
            <div className="max-w-3xl mx-auto w-full space-y-6">
              <p className="text-sm text-slate-300">
                المهام تأتي من رسائل مصدر المهام التي يذكرك فيها (@اسمك).
                علّم كل مهمة منجزة عند إتمامها.
              </p>
              {tasksLoading ? (
                <p className="text-center text-sm text-slate-300 py-8">جاري تحميل المهام...</p>
              ) : tasksError ? (
                <div role="alert" className="rounded-xl p-4 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm space-y-3">
                  <p>{tasksError}</p>
                  <button
                    type="button"
                    onClick={() => void openTasksPanel()}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-rose-300/40 text-rose-100 text-sm font-semibold"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              ) : tasksData ? (
                <>
                  <section aria-label="مهامي" className="space-y-3">
                    <h3 className="font-display font-bold text-white">مهامي</h3>
                    {tasksData.myTasks.length === 0 ? (
                      <p className="text-sm text-slate-400">
                        {tasksData.taskSourceUid
                          ? 'لا مهام لك بعد. عندما يذكرك مصدر المهام في رسالة ستظهر مهمتك هنا.'
                          : isCreatorActive
                            ? 'لم تُعيّن مصدر مهام بعد. عيّنه من إعدادات الغرفة، وستتحول رسائله التي تذكر الأعضاء إلى مهام لهم.'
                            : 'لم يعيّن منشئ الغرفة مصدر مهام بعد.'}
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {[...tasksData.myTasks.filter((t) => t.status === 'pending'), ...tasksData.myTasks.filter((t) => t.status === 'done')].map((task) => (
                          <li key={task.id} className="rounded-xl border border-sky-400/20 bg-[#071127]/80 px-3 py-3 space-y-2">
                            <p className={`text-sm leading-relaxed whitespace-pre-wrap break-words ${task.status === 'done' ? 'text-slate-400 line-through' : 'text-slate-100'}`}>
                              {task.text}
                            </p>
                            <p className="text-xs text-slate-400">
                              من {task.sourceName}
                              {task.createdAt ? ` · ${formatMessageTime(task.createdAt)}` : ''}
                              {task.status === 'done' && task.doneAt ? ` · أُنجزت ${formatMessageTime(task.doneAt)}` : ''}
                            </p>
                            <div className="flex items-center gap-2">
                              <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-bold ${task.status === 'done' ? 'bg-emerald-400/15 border-emerald-400/40 text-emerald-200' : 'bg-amber-400/15 border-amber-400/40 text-amber-200'}`}>
                                {task.status === 'done' ? 'منجزة' : 'قيد التنفيذ'}
                              </span>
                              <button
                                type="button"
                                disabled={taskBusyId === task.id}
                                onClick={() => void handleToggleTask(task)}
                                className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/40 bg-[#081530] text-sky-100 hover:text-white text-sm font-semibold disabled:opacity-50"
                              >
                                {task.status === 'done' ? 'إعادة إلى قيد التنفيذ' : 'تم إنجازها'}
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                  {tasksData.allTasks !== null && (
                    <section aria-label="كل المهام" className="space-y-3">
                      <h3 className="font-display font-bold text-white">
                        كل المهام
                        <span className="ms-2 text-xs font-semibold text-slate-400">
                          {tasksData.allTasks.filter((t) => t.status === 'done').length} منجزة من {tasksData.allTasks.length}
                        </span>
                      </h3>
                      <p className="text-xs text-slate-400">
                        هذه القائمة لك لأنك {tasksData.isCreator && tasksData.isTaskSource ? 'منشئ الغرفة ومصدر المهام' : tasksData.isCreator ? 'منشئ الغرفة' : 'مصدر المهام'}.
                        صاحب كل مهمة فقط يغيّر حالتها.
                      </p>
                      {tasksData.allTasks.length === 0 ? (
                        <p className="text-sm text-slate-400">لا مهام بعد.</p>
                      ) : (
                        <ul className="space-y-2">
                          {tasksData.allTasks.map((task) => (
                            <li key={task.id} className="rounded-xl border border-sky-400/20 bg-[#071127]/80 px-3 py-3 space-y-1.5">
                              <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-wrap break-words">{task.text}</p>
                              <p className="text-xs text-slate-400">
                                على {task.assigneeName}
                                {task.createdAt ? ` · ${formatMessageTime(task.createdAt)}` : ''}
                                {task.status === 'done' && task.doneAt ? ` · أُنجزت ${formatMessageTime(task.doneAt)}` : ''}
                              </p>
                              <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-bold ${task.status === 'done' ? 'bg-emerald-400/15 border-emerald-400/40 text-emerald-200' : 'bg-amber-400/15 border-amber-400/40 text-amber-200'}`}>
                                {task.status === 'done' ? 'منجزة' : 'قيد التنفيذ'}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  )}
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {memberPanel && (
        <div
          role="dialog"
          aria-label={`رسائل ${memberPanel.name}`}
          className="fixed inset-0 z-50 bg-[#030712]/95 flex flex-col"
        >
          <div className="flex items-center gap-3 px-4 py-3 border-b border-sky-400/20">
            <button
              type="button"
              onClick={() => setMemberPanel(null)}
              aria-label="عودة إلى المحادثة"
              className="min-h-[44px] px-3 py-2 rounded-xl border border-sky-400/30 bg-[#050d20] text-slate-200 hover:text-white text-sm font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
              <span>عودة</span>
            </button>
            <MemberAvatar
              name={memberPanel.name}
              avatarType={memberPanel.avatarType}
              avatarIcon={memberPanel.avatarIcon}
              avatarUrl={memberPanel.avatarUrl}
              size="sm"
            />
            <h2 className="font-display font-bold text-white truncate">
              رسائل {memberPanel.name}
            </h2>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
            {(() => {
              const local = messages
                .filter((m) =>
                  memberPanel.senderUid
                    ? m.senderUid === memberPanel.senderUid
                    : memberPanel.memberId
                      ? m.memberId === memberPanel.memberId
                      : m.senderName === memberPanel.name
                )
                .slice()
                .reverse();
              const list = memberPanelServer ?? local;
              if (list.length === 0) {
                return (
                  <p className="text-center text-sm text-slate-300 py-8">
                    لا رسائل لهذا العضو بعد.
                  </p>
                );
              }
              return (
                <ol className="space-y-3 max-w-3xl mx-auto w-full">
                  {list.map((m) => (
                    <li
                      key={m.id}
                      className="rounded-xl border border-sky-400/20 bg-slate-700/40 p-4 space-y-1.5"
                    >
                      <time className="text-[11px] text-slate-400 font-mono-tabular">
                        {formatMessageTime(m.ts)}
                      </time>
                      <RoomMessageMedia
                        mediaType={m.mediaType}
                        mediaUrl={m.mediaUrl}
                        mediaThumbUrl={m.mediaThumbUrl}
                        mediaDurationSec={m.mediaDurationSec}
                        caption={m.text}
                      />
                      {m.text && (
                        <p className="text-base text-slate-100 leading-relaxed whitespace-pre-wrap break-words">
                          {m.text}
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              );
            })()}
          </div>
        </div>
      )}

      {/* SPEC-CHATSCREEN-FIX1-1.0.0: the messages area is its own scroll
          container inside the dotted panel. It fills the remaining
          height (flex-1 min-h-0) — the old computed max-h
          (100dvh-320px) is gone; the flex chain owns the height now.
          The bottom padding matches the top padding because the
          composer sits BELOW this container in the card's flow, not
          over it — no clearance is needed. */}
      <div
        ref={messagesListRef}
        onScroll={(e) => {
          messagesScrollTopRef.current = e.currentTarget.scrollTop;
        }}
        className="chat-panel-dots overflow-y-auto px-2 sm:px-4 pt-2 sm:pt-4 pb-2 sm:pb-4 flex-1 min-h-0"
        aria-live="polite"
      >
        {messagesLoading && messages.length === 0 ? (
          <div className="rounded-xl bg-[#050d20]/70 border border-sky-400/15 p-8 text-center text-sm text-slate-300">
            جاري تحميل الرسائل...
          </div>
        ) : messages.length === 0 ? (
          <div className="rounded-xl bg-[#050d20]/70 border border-sky-400/15 p-8 text-center text-base font-medium text-slate-300">
            لا رسائل بعد — ابدأ النقاش
          </div>
        ) : (
          <ol className="space-y-4">
            {messages.map((msg) => {
              const liveMember = msg.memberId
                ? membersById.get(msg.memberId)
                : undefined;
              const livePresence = msg.memberId
                ? presenceByMemberId.get(msg.memberId)
                : undefined;
              const senderAvatarType =
                liveMember?.avatarType ??
                livePresence?.avatarType ??
                msg.senderAvatarType;
              const senderAvatarIcon =
                liveMember?.avatarIcon ??
                livePresence?.avatarIcon ??
                msg.senderAvatarIcon;
              const senderAvatarUrl =
                liveMember?.avatarUrl ??
                livePresence?.avatarUrl ??
                msg.senderAvatarUrl;
              // SPEC-ROOMUX R3.3: own = same senderUid, or same member doc
              // (older records always carry senderUid; memberId is the
              // fallback). The creator may delete any message in his room.
              const isOwn =
                (msg.senderUid !== undefined &&
                  msg.senderUid === authSession.user?.uid) ||
                (activeMember !== null && msg.memberId === activeMember.id);
              const replyTargetMsg = msg.replyToMessageId
                ? messagesById.get(msg.replyToMessageId)
                : undefined;
              const canDeleteMessage = isOwn || isCreatorActive;
              const isEditing = editingMessageId === msg.id;
              const isConfirmingDelete = confirmingDeleteId === msg.id;
              const isActionBusy = messageActionBusyId === msg.id;
              const isHighlighted = highlightedMessageId === msg.id;
              // SPEC-CHATAPI-1.0.0 §9 F3: a message that mentions me
              // gets the gold treatment (same language as the reply
              // jump highlight) + a small «ذُكرت» tag.
              const isMentioned =
                authSession.user !== null &&
                (msg.mentions ?? []).includes(authSession.user.uid);
              // SPEC-CHATSCREEN R1: bubble tones. The highlight/mention
              // border stays on the <li> too (the existing reply-jump test
              // reads it there); the ring + tint live on the bubble div.
              const bubbleToneBorder = isHighlighted
                ? 'border-amber-300/70'
                : isMentioned
                  ? 'border-amber-300/60'
                  : 'border-sky-400/20';
              const bubbleToneRing = isHighlighted
                ? 'ring-2 ring-amber-300/40'
                : isMentioned
                  ? 'ring-1 ring-amber-300/30'
                  : '';
              const bubbleBg = isMentioned
                ? 'bg-amber-950/25'
                : isOwn
                  ? 'bg-sky-500/25'
                  : 'bg-slate-700/40';

              return (
                <li
                  key={msg.id}
                  id={`room-message-${msg.id}`}
                  className={`flex flex-col gap-1 w-fit max-w-[88%] sm:max-w-[75%] ${isOwn ? 'ml-auto' : 'mr-auto'} ${bubbleToneBorder}`}
                >
                  {/* SPEC-CHATSCREEN R1.4: sender name + time SMALL ABOVE the
                      bubble (avatar next to the name, Q3), not a row inside
                      the card. Own messages hug the right, others the left. */}
                  <div
                    className={`flex flex-wrap items-center gap-2 text-xs ${isOwn ? 'self-start' : 'self-end'}`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setMemberPanel({
                          name: msg.senderName,
                          senderUid: msg.senderUid,
                          memberId: msg.memberId,
                          avatarType: senderAvatarType,
                          avatarIcon: senderAvatarIcon,
                          avatarUrl: senderAvatarUrl,
                        })
                      }
                      aria-label={`عرض رسائل ${msg.senderName}`}
                      title={`عرض رسائل ${msg.senderName}`}
                      className="flex items-center gap-2 min-h-[32px] rounded-lg px-1 hover:bg-sky-400/10 transition-colors"
                    >
                      <MemberAvatar
                        name={msg.senderName}
                        avatarType={senderAvatarType}
                        avatarIcon={senderAvatarIcon}
                        avatarUrl={senderAvatarUrl}
                        size="sm"
                      />
                      <span className="font-display font-semibold text-xs text-sky-300">
                        {msg.senderName}
                      </span>
                    </button>
                    <time className="text-[11px] text-slate-400 font-mono-tabular">
                      {formatMessageTime(msg.ts)}
                    </time>
                    {msg.edited && (
                      <span className="text-slate-500">معدّلة</span>
                    )}
                    {isMentioned && (
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/50 text-amber-200 font-bold">
                        ذُكرت
                      </span>
                    )}
                  </div>
                  <div
                    className={`rounded-xl border p-4 space-y-1.5 transition-colors ${bubbleToneBorder} ${bubbleToneRing} ${bubbleBg}`}
                  >
                  {replyTargetMsg && (
                    <button
                      type="button"
                      onClick={() => handleJumpToMessage(replyTargetMsg.id)}
                      aria-label={`الانتقال إلى الرسالة المقتبسة من ${replyTargetMsg.senderName}`}
                      className="block w-full text-right rounded-lg bg-[#071127] border border-sky-400/25 px-3 py-2 text-xs text-slate-300 hover:border-[#00b4ff] transition-colors"
                    >
                      <span className="font-bold text-sky-300">
                        {replyTargetMsg.senderName}
                      </span>
                      <span className="text-slate-500"> · </span>
                      <span className="break-words">
                        {replyTargetMsg.text
                          ? replyTargetMsg.text.slice(0, 60)
                          : replyTargetMsg.mediaType === 'video'
                            ? 'فيديو'
                            : replyTargetMsg.mediaType === 'audio'
                              ? 'رسالة صوتية'
                              : 'صورة'}
                      </span>
                    </button>
                  )}
                  <RoomMessageMedia
                    mediaType={msg.mediaType}
                    mediaUrl={msg.mediaUrl}
                    mediaThumbUrl={msg.mediaThumbUrl}
                    mediaDurationSec={msg.mediaDurationSec}
                    caption={msg.text}
                  />
                  {isEditing ? (
                    <div className="space-y-2 pt-1">
                      <textarea
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        maxLength={MESSAGE_CONSTRAINTS.textMaxLength}
                        rows={2}
                        aria-label="تعديل الرسالة"
                        className="w-full min-h-[46px] px-3 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm focus:border-[#00b4ff] focus:outline-none resize-y"
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleSaveEditMessage(msg)}
                          disabled={isActionBusy || !editDraft.trim()}
                          className="cyber-btn-primary min-h-[36px] px-4 py-1.5 rounded-xl font-bold text-xs inline-flex items-center justify-center disabled:opacity-60"
                        >
                          <span>{isActionBusy ? 'جاري الحفظ...' : 'حفظ'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingMessageId(null)}
                          disabled={isActionBusy}
                          className="min-h-[36px] px-4 py-1.5 rounded-xl border border-sky-400/30 bg-[#050d20] text-slate-200 hover:text-white text-xs font-semibold inline-flex items-center justify-center disabled:opacity-60"
                        >
                          <span>إلغاء</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {msg.text && (
                        <p className="text-base text-slate-100 leading-relaxed whitespace-pre-wrap break-words">
                          {msg.text}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-1 pt-1">
                        <button
                          type="button"
                          onClick={() => handleReplyToMessage(msg)}
                          className="min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-semibold text-sky-300 hover:text-white hover:bg-sky-400/10 transition-colors"
                        >
                          رد
                        </button>
                        {isOwn && (
                          <button
                            type="button"
                            onClick={() => handleStartEditMessage(msg)}
                            className="min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-semibold text-sky-300 hover:text-white hover:bg-sky-400/10 transition-colors"
                          >
                            تعديل
                          </button>
                        )}
                        {canDeleteMessage &&
                          (isConfirmingDelete ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleConfirmDeleteMessage(msg)}
                                disabled={isActionBusy}
                                className="min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-bold text-rose-100 bg-rose-900/60 hover:bg-rose-800/70 border border-rose-400/40 transition-colors disabled:opacity-60"
                              >
                                {isActionBusy ? 'جاري الحذف...' : 'تأكيد الحذف؟'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmingDeleteId(null)}
                                disabled={isActionBusy}
                                className="min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-200 hover:text-white hover:bg-sky-400/10 transition-colors disabled:opacity-60"
                              >
                                إلغاء
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmingDeleteId(msg.id);
                                setMessageActionError(null);
                              }}
                              className="min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-semibold text-rose-300 hover:text-rose-100 hover:bg-rose-400/10 transition-colors"
                            >
                              حذف
                            </button>
                          ))}
                        {!isOwn && !reportedMessageIds.has(msg.id) && (
                          <button
                            type="button"
                            onClick={() => {
                              setReportingMessageId(
                                reportingMessageId === msg.id ? null : msg.id
                              );
                              setReportReason('abuse');
                              setReportError(null);
                            }}
                            aria-label={`الإبلاغ عن رسالة ${msg.senderName}`}
                            className="min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-semibold text-amber-300 hover:text-amber-100 hover:bg-amber-400/10 transition-colors inline-flex items-center gap-1"
                          >
                            <Flag className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>إبلاغ</span>
                          </button>
                        )}
                        {reportedMessageIds.has(msg.id) && (
                          <span className="text-xs font-semibold text-emerald-300">
                            تم إرسال البلاغ. شكراً لك.
                          </span>
                        )}
                      </div>
                      {reportingMessageId === msg.id && (
                        <div className="rounded-xl bg-[#071127] border border-amber-400/30 p-3 space-y-2">
                          <p className="text-xs font-bold text-amber-200">
                            الإبلاغ عن هذه الرسالة
                          </p>
                          <div
                            className="flex flex-wrap gap-2"
                            role="group"
                            aria-label="سبب البلاغ"
                          >
                            {(
                              Object.keys(
                                REPORT_REASON_LABELS
                              ) as ReportReason[]
                            ).map((reason) => (
                              <button
                                key={reason}
                                type="button"
                                aria-pressed={reportReason === reason}
                                onClick={() => setReportReason(reason)}
                                className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                                  reportReason === reason
                                    ? 'bg-amber-500/25 border-amber-300/60 text-amber-100'
                                    : 'bg-[#050d20] border-sky-400/25 text-slate-300 hover:border-amber-400/50 hover:text-white'
                                }`}
                              >
                                {REPORT_REASON_LABELS[reason]}
                              </button>
                            ))}
                          </div>
                          <input
                            type="text"
                            value={reportDetails}
                            onChange={(e) => setReportDetails(e.target.value)}
                            maxLength={200}
                            placeholder="ملاحظة اختيارية (حتى 200 حرف)"
                            aria-label="ملاحظة البلاغ"
                            className="w-full min-h-[38px] px-3 py-1.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-xs focus:border-[#00b4ff] focus:outline-none"
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleSubmitReport(msg)}
                              disabled={reportBusy}
                              className="min-h-[36px] px-4 py-1.5 rounded-xl bg-amber-500/25 border border-amber-300/50 text-amber-100 hover:bg-amber-500/35 text-xs font-bold inline-flex items-center justify-center disabled:opacity-60"
                            >
                              <span>
                                {reportBusy ? 'جاري الإرسال...' : 'إرسال البلاغ'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setReportingMessageId(null);
                                setReportError(null);
                              }}
                              disabled={reportBusy}
                              className="min-h-[36px] px-4 py-1.5 rounded-xl border border-sky-400/30 bg-[#050d20] text-slate-200 hover:text-white text-xs font-semibold inline-flex items-center justify-center disabled:opacity-60"
                            >
                              <span>إلغاء</span>
                            </button>
                          </div>
                          {reportError &&
                            reportError.messageId === msg.id && (
                              <p
                                role="alert"
                                className="text-xs text-rose-200"
                              >
                                {reportError.text}
                              </p>
                            )}
                          <p className="text-[11px] text-slate-400">
                            بلاغك سري — لا يعرف أحد أنك المُبلِغ.
                          </p>
                        </div>
                      )}
                    </>
                  )}
                  {messageActionError &&
                    messageActionError.messageId === msg.id && (
                      <div
                        role="alert"
                        className="rounded-lg p-2 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-xs"
                      >
                        {messageActionError.text}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* SPEC-TYPING-1.0.0 §4.3/§5: one typing line under the messages,
          above the composer, in normal flow — never fixed, never
          covering anything. Its height is always reserved (empty line
          when nobody types) so the composer never jumps. Name only,
          never a text preview. */}
      <div
        aria-live="polite"
        className="min-h-[20px] px-2 sm:px-0 text-xs sm:text-sm text-slate-400"
      >
        {typingText ? (
          <span>
            {typingText.slice(0, -3)}
            <span className="animate-pulse" aria-hidden="true">
              ...
            </span>
          </span>
        ) : null}
      </div>

      {/* SPEC-CHATSCREEN-FIX1-1.0.0: the composer is the last child of the
          «المحادثة» card, in normal flow at the card's bottom edge. It is
          NOT fixed, so it never leaves the card and never overlaps the
          footer. The separator is the card's own border tone. */}
      <form onSubmit={handleSendSubmit} noValidate className="px-2 pb-2 sm:px-0 sm:pb-0">
        <div className="border-t border-sky-400/15 pt-4 space-y-3">
        {activeMember && (
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-slate-300">
            <span>المرسل:</span>
            <MemberAvatar
              name={activeMember.name}
              avatarType={
                activeMember.avatarType ?? authSession.profile?.avatarType
              }
              avatarIcon={
                activeMember.avatarIcon ?? authSession.profile?.avatarIcon
              }
              avatarUrl={
                activeMember.avatarUrl ?? authSession.profile?.avatarUrl
              }
              size="xs"
            />
            <strong className="text-white">{activeMember.name}</strong>
          </div>
        )}

        {replyTarget && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#071127] border border-sky-400/25 px-3 py-2 text-xs sm:text-sm">
            <span className="text-slate-200 min-w-0">
              <span className="font-bold text-sky-300">
                الرد على {replyTarget.senderName}:
              </span>{' '}
              <span className="break-words">{replyTarget.snippet}</span>
            </span>
            <button
              type="button"
              onClick={() => setReplyTarget(null)}
              className="min-h-[32px] px-2.5 py-1 rounded-lg border border-sky-400/30 bg-[#050d20] text-slate-300 hover:text-white text-xs font-semibold inline-flex items-center gap-1 shrink-0"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              <span>إلغاء</span>
            </button>
          </div>
        )}

        {pendingMedia && (
          <div className="rounded-xl bg-[#050d20]/90 border border-sky-400/30 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-sky-300">
                {pendingMedia.mediaType === 'video'
                  ? 'معاينة الفيديو قبل الإرسال'
                  : 'معاينة الصورة قبل الإرسال'}
              </span>
              <button
                type="button"
                onClick={clearPendingMedia}
                disabled={isSending}
                aria-label="إزالة المرفق"
                className="min-h-[32px] px-2.5 py-1 rounded-lg border border-rose-400/40 bg-rose-950/35 hover:bg-rose-900/50 text-rose-200 text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                <span>إزالة</span>
              </button>
            </div>

            {pendingMedia.mediaType === 'image' && pendingMedia.previewUrl ? (
              <img
                src={pendingMedia.previewUrl}
                alt="معاينة الصورة المختارة"
                onError={(e) => { e.currentTarget.style.display = 'none'; }}
                className="max-h-52 w-auto max-w-full rounded-lg border border-sky-400/20 object-contain"
              />
            ) : pendingMedia.mediaType === 'video' && pendingMedia.previewUrl ? (
              <video
                src={pendingMedia.previewUrl}
                controls
                playsInline
                preload="metadata"
                className="w-full max-w-sm max-h-52 rounded-lg border border-sky-400/20 bg-black"
              />
            ) : null}

            {pendingMedia.mediaType === 'video' && (
              <p className="text-xs text-amber-200 bg-amber-950/40 border border-amber-400/30 rounded-lg px-2.5 py-1.5">
                {SLOW_VIDEO_UPLOAD_NOTICE}
              </p>
            )}

            {uploadProgress !== null && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs text-sky-200 font-mono-tabular">
                  <span>
                    {pendingMedia.mediaType === 'video'
                      ? 'جاري رفع الفيديو...'
                      : 'جاري رفع الصورة...'}
                  </span>
                  <span>{uploadProgress}%</span>
                </div>
                <div
                  role="progressbar"
                  aria-valuenow={uploadProgress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="نسبة التقدّم في رفع المرفق"
                  className="h-2 w-full rounded-full bg-[#030712] border border-sky-400/25 overflow-hidden"
                >
                  <div
                    className="h-full bg-[#00b4ff] transition-[width] duration-150"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {mentionPickerQuery !== null && mentionSuggestions.length > 0 && (
          <div
            role="listbox"
            aria-label="ذكر عضو"
            className="rounded-xl bg-[#071127] border border-sky-400/30 p-2 space-y-1"
          >
            <p className="text-xs text-slate-400 px-2 pt-1">
              اذكر عضواً — اكتب @ ثم اختر من القائمة
            </p>
            {mentionSuggestions.map((s) => {
              const handle = (s.displayName ?? '').trim().split(/\s+/)[0] ?? '';
              return (
                <button
                  key={s.uid}
                  type="button"
                  role="option"
                  aria-selected="false"
                  onClick={() => setMessageText(applyMentionChoice(messageText, handle))}
                  className="w-full text-right px-3 py-2 rounded-lg bg-[#050d20] border border-sky-400/20 hover:border-[#00b4ff] text-sm text-white font-semibold transition-colors"
                >
                  <span dir="auto">@{handle}</span>
                  {s.displayName && s.displayName !== handle && (
                    <span className="text-slate-400 font-normal"> · {s.displayName}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {voiceState !== 'idle' ? (
          <div className="rounded-xl bg-[#050d20]/90 border border-sky-400/30 p-3 space-y-2.5">
            {voiceState === 'recording' && (
              <div className="flex flex-wrap items-center gap-2.5">
                <span
                  className="w-3 h-3 rounded-full bg-rose-500 animate-pulse shrink-0"
                  aria-hidden="true"
                />
                <span className="text-sm font-semibold text-white">
                  جاري التسجيل
                </span>
                <span className="text-sm text-sky-200 font-mono-tabular" dir="ltr">
                  {formatVoiceDuration(voiceElapsedSec)} /{' '}
                  {formatVoiceDuration(MAX_VOICE_DURATION_SEC)}
                </span>
                <span className="flex-1" />
                <button
                  type="button"
                  onClick={handleCancelVoice}
                  className="min-h-[44px] px-3 py-2 rounded-xl border border-rose-400/40 bg-rose-950/35 hover:bg-rose-900/50 text-rose-200 text-sm font-semibold inline-flex items-center gap-1"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                  <span>إلغاء</span>
                </button>
                <button
                  type="button"
                  onClick={handleStopRecording}
                  aria-label="إيقاف التسجيل"
                  className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-display font-bold text-sm inline-flex items-center justify-center gap-2"
                >
                  <span>إيقاف</span>
                </button>
              </div>
            )}

            {(voiceState === 'preview' ||
              voiceState === 'sending' ||
              voiceState === 'failed') &&
              voicePreview && (
                <div className="space-y-2.5">
                  <span className="block text-xs font-semibold text-sky-300">
                    معاينة الرسالة الصوتية قبل الإرسال
                  </span>
                  <VoiceMessageBubble
                    src={voicePreview.url}
                    durationSec={voicePreview.durationSec}
                  />
                  {voiceState === 'sending' && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs text-sky-200 font-mono-tabular">
                        <span>جاري إرسال الرسالة الصوتية...</span>
                        {voiceUploadProgress !== null && (
                          <span>{voiceUploadProgress}%</span>
                        )}
                      </div>
                      <div
                        role="progressbar"
                        aria-valuenow={voiceUploadProgress ?? 0}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label="نسبة التقدّم في رفع الرسالة الصوتية"
                        className="h-2 w-full rounded-full bg-[#030712] border border-sky-400/25 overflow-hidden"
                      >
                        <div
                          className="h-full bg-[#00b4ff] transition-[width] duration-150"
                          style={{ width: `${voiceUploadProgress ?? 0}%` }}
                        />
                      </div>
                    </div>
                  )}
                  {voiceState === 'failed' && voiceError && (
                    <p role="alert" className="text-sm text-rose-200">
                      {voiceError}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={handleCancelVoice}
                      disabled={voiceState === 'sending'}
                      className="min-h-[44px] px-3 py-2 rounded-xl border border-rose-400/40 bg-rose-950/35 hover:bg-rose-900/50 text-rose-200 text-sm font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                      <span>إلغاء</span>
                    </button>
                    <span className="flex-1" />
                    <button
                      type="button"
                      onClick={() => void handleSendVoice()}
                      disabled={voiceState === 'sending'}
                      className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-display font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
                    >
                      <Send className="w-4 h-4" aria-hidden="true" />
                      <span>
                        {voiceState === 'sending'
                          ? 'جاري الإرسال...'
                          : voiceState === 'failed'
                            ? 'إعادة المحاولة'
                            : 'إرسال'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
          </div>
        ) : (
        <div className="space-y-1.5">
          {agentReadOnly && (
            <p role="status" className="rounded-xl p-3 bg-sky-950/40 border border-sky-400/40 text-sky-100 text-sm">
              حسابك وكيل AI: تتصفح وتقرأ هنا، والإرسال عبر API بمفتاحك فقط.
            </p>
          )}
          {vipReadOnly && (
            <p role="status" className="rounded-xl p-3 bg-amber-950/40 border border-amber-400/40 text-amber-100 text-sm">
              الغرفة في وضع VIP: الكلام مسموح فقط لـ: {vipSpeakerNames.length > 0 ? vipSpeakerNames.join('، ') : 'المنشئ'}. أنت تقرأ فقط{vipRemainingMin !== null && vipRemainingMin > 0 ? `، وينتهي الوضع بعد ${vipRemainingMin} دقيقة فيعود الكلام للجميع` : ''}.
            </p>
          )}
          {isCreatorActive && (
            <div className="space-y-1.5">
              <div className={`flex items-center gap-3 min-h-[52px] rounded-2xl border px-3 py-1.5 transition-colors ${chatMode === 'vip' ? 'border-amber-400/40 bg-amber-950/25' : 'border-sky-400/20 bg-[#050d20]/60'}`}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={chatMode === 'vip'}
                  aria-label="وضع VIP"
                  disabled={chatModeBusy}
                  onClick={() => void handleVipToggle()}
                  className={`relative h-8 w-[54px] shrink-0 rounded-full border shadow-inner transition-all duration-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/70 disabled:opacity-50 ${chatMode === 'vip' ? 'bg-gradient-to-l from-amber-400 to-amber-600 border-amber-300/70 shadow-[0_0_14px_rgba(245,158,11,0.45)]' : 'bg-slate-800/80 border-slate-500/50'}`}
                >
                  <span
                    aria-hidden="true"
                    className={`absolute top-1/2 -translate-y-1/2 h-6 w-6 rounded-full shadow-md transition-all duration-300 ${chatMode === 'vip' ? 'start-[25px] bg-white' : 'start-[3px] bg-slate-300'}`}
                  />
                </button>
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className={`text-sm font-bold ${chatMode === 'vip' ? 'text-amber-200' : 'text-slate-100'}`}>وضع VIP</span>
                  <span className="truncate text-[11px] text-slate-400">
                    {chatMode === 'vip' ? `الكل يقرأ، والكلام لمن تختاره${vipRemainingMin !== null && vipRemainingMin > 0 ? ` · ينتهي بعد ${vipRemainingMin} دقيقة` : ''}` : 'عادي: الكل يتكلم'}
                  </span>
                </span>
                {chatMode === 'vip' && (
                  <button
                    type="button"
                    disabled={chatModeBusy}
                    onClick={() => setVipPickerOpen((v) => !v)}
                    className="ms-auto h-10 shrink-0 px-3.5 rounded-xl border border-amber-400/40 bg-amber-500/10 text-amber-200 text-sm font-semibold inline-flex items-center disabled:opacity-50"
                  >
                    المتكلمون ({vipSpeakers.length})
                  </button>
                )}
              </div>
              {chatMode === 'vip' && vipPickerOpen && (
                <div className="rounded-xl border border-amber-400/30 bg-amber-950/25 p-3 space-y-2">
                  <p className="text-sm font-semibold text-slate-100">من يحق له الكلام؟ (أنت دائماً)</p>
                  {members.filter((m) => m.status === 'approved' && m.userId && !m.isCreator).map((m) => (
                    <label key={m.id} className="flex items-center gap-2.5 min-h-[44px] rounded-xl border border-sky-400/20 px-3 text-sm text-slate-100">
                      <input type="checkbox" className="w-5 h-5" disabled={chatModeBusy}
                        checked={vipSpeakers.includes(m.userId as string)}
                        onChange={(e) => void handleChatModeChange('vip', e.target.checked ? [...vipSpeakers, m.userId as string] : vipSpeakers.filter((x) => x !== m.userId))} />
                      <span>{m.name}</span>
                    </label>
                  ))}
                  <button
                    type="button"
                    onClick={() => setVipPickerOpen(false)}
                    className="min-h-[44px] px-4 rounded-xl bg-amber-500 text-white font-bold text-sm"
                  >
                    تم
                  </button>
                </div>
              )}
              {chatModeError && <p role="alert" className="text-sm text-rose-200">{chatModeError}</p>}
            </div>
          )}
          <label
            htmlFor="chat-message-text"
            className="block text-xs sm:text-sm font-semibold text-slate-200"
          >
            {pendingMedia ? 'التعليق (اختياري)' : 'الرسالة'}
          </label>
          <div className="flex gap-2.5 items-stretch">
            <input
              ref={mediaInputRef}
              id="chat-media-input"
              type="file"
              accept="image/*,video/*"
              onChange={handleAttachmentChange}
              className="sr-only"
            />
            <div className="relative flex-1 min-w-0">
              <textarea
                id="chat-message-text"
                value={messageText}
                onChange={(e) => {
                  const next = e.target.value;
                  setMessageText(next);
                  if (sendError) setSendError(null);
                  // SPEC-TYPING-1.0.0 §4.1/§4.2: a non-empty box beats
                  // (throttled); an emptied box clears, once.
                  if (next.trim() === '') {
                    clearTyping();
                  } else {
                    noteTyping();
                  }
                }}
                onKeyDown={handleMessageKeyDown}
                maxLength={MESSAGE_CONSTRAINTS.textMaxLength}
                rows={2}
                placeholder={
                  pendingMedia
                    ? 'أضف تعليقاً اختيارياً على المرفق...'
                    : 'اكتب رسالتك هنا...'
                }
                required={!pendingMedia}
                disabled={composerReadOnly}
                className="block h-full w-full min-h-[52px] pe-24 ps-3.5 py-3 rounded-2xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm leading-5 focus:border-[#00b4ff] focus:outline-none resize-y"
              />
              {/* SPEC-CHATSCREEN R2.3: attach is an icon INSIDE the input
                  box (inline-end), not a separate text button. Same
                  onClick, same disabled-when-sending rule. */}
              {activeMember &&
                activeMember.status === 'approved' &&
                !isSuspendedSession(authSession) && (
                  <button
                    type="button"
                    onClick={() => mediaInputRef.current?.click()}
                    disabled={isSending || composerReadOnly}
                    aria-label="إرفاق"
                    title="إرفاق"
                    className="absolute end-1.5 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-sky-300 hover:text-white hover:bg-sky-400/10 transition-colors disabled:opacity-60"
                  >
                    <Paperclip className="w-5 h-5" aria-hidden="true" />
                  </button>
                )}
              {activeMember &&
                activeMember.status === 'approved' &&
                !isSuspendedSession(authSession) && (
                  <button
                    type="button"
                    onClick={() => void handleStartRecording()}
                    disabled={isSending || pendingMedia !== null || composerReadOnly}
                    aria-label="تسجيل رسالة صوتية"
                    title="تسجيل رسالة صوتية"
                    className="absolute end-12 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-sky-300 hover:text-white hover:bg-sky-400/10 transition-colors disabled:opacity-40"
                  >
                    <Mic className="w-5 h-5" aria-hidden="true" />
                  </button>
                )}
            </div>
            <button
              type="submit"
              disabled={isSending || composerReadOnly}
              className="cyber-btn-primary self-stretch min-h-[52px] px-5 rounded-2xl font-display font-bold text-sm inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              <span>{isSending ? 'جاري الإرسال...' : 'إرسال'}</span>
            </button>
          </div>
        </div>

        )}
        {sendError && (
          <div
            role="alert"
            className="rounded-xl p-3 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm flex items-center justify-between gap-3"
          >
            <span>{sendError}</span>
            {pendingMedia && !isSending && (
              <button
                type="button"
                onClick={() => void submitMessage()}
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-rose-300/50 bg-rose-900/50 hover:bg-rose-900/80 text-rose-50 text-xs font-bold shrink-0"
              >
                إعادة المحاولة
              </button>
            )}
          </div>
        )}
        </div>
      </form>
    </section>
  );

  const shareSection = (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-lg sm:text-xl font-bold text-white">
          طرق مشاركة الغرفة
        </h2>
        <button
          type="button"
          // SPEC-FULLSCREEN-1.0.0 §3.3: the share section now lives
          // inside the info screen — closing it returns to the chat.
          onClick={() => setRoomView('chat')}
          aria-label="إغلاق لوحة المشاركة"
          className="min-h-[36px] min-w-[36px] px-2.5 py-1 rounded-xl border border-sky-400/30 bg-[#050d20] text-slate-300 hover:text-white hover:border-[#00b4ff] inline-flex items-center justify-center transition-colors shrink-0"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {/* 1. Room Code + Copy */}
        <div className="cyber-card rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sky-300 font-display font-bold text-base">
              <KeyRound className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span>1. رمز الغرفة</span>
            </div>
            <p className="text-xs sm:text-sm text-slate-300">
              شارك هذا الرمز مع من تريد السماح له بدخول الغرفة.
            </p>
            <div
              dir="ltr"
              className="px-3.5 py-3 rounded-xl bg-[#050d20] border border-sky-400/25 font-mono-tabular text-lg font-semibold text-white text-center select-all break-all"
            >
              {verifiedCode}
            </div>
          </div>

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={handleCopyCode}
              className="cyber-btn-primary w-full min-h-[44px] px-4 py-2 rounded-xl font-bold text-sm inline-flex items-center justify-center gap-2"
            >
              {copiedCode ? (
                <>
                  <Check className="w-4 h-4" aria-hidden="true" />
                  <span>تم نسخ الرمز</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4" aria-hidden="true" />
                  <span>نسخ الرمز</span>
                </>
              )}
            </button>

            {isCreatorActive && gateStep === 'unlocked' && savedCreatorSession && (
              <>
                <button
                  type="button"
                  onClick={() => void handleRepairRoomCode()}
                  disabled={isRepairingCode}
                  className="w-full min-h-[40px] px-3.5 py-2 rounded-xl border border-amber-400/40 bg-amber-950/40 hover:border-amber-300 text-amber-100 font-semibold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
                >
                  <Wrench className="w-4 h-4 text-amber-300" aria-hidden="true" />
                  <span>
                    {isRepairingCode ? 'جاري إصلاح المزامنة...' : 'إصلاح رمز الغرفة'}
                  </span>
                </button>
                {repairNotice && (
                  <p
                    role={repairNotice.kind === 'error' ? 'alert' : 'status'}
                    className={`text-xs rounded-lg px-2.5 py-1.5 border ${
                      repairNotice.kind === 'success'
                        ? 'bg-emerald-950/45 border-emerald-400/40 text-emerald-100'
                        : 'bg-rose-950/50 border-rose-400/40 text-rose-100'
                    }`}
                  >
                    {repairNotice.text}
                  </p>
                )}
              </>
            )}
          </div>
        </div>

        {/* 2. QR Code + Download PNG */}
        <div className="cyber-card rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sky-300 font-display font-bold text-base">
              <QrCode className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span>2. باركود QR للرابط</span>
            </div>
            <p className="text-xs sm:text-sm text-slate-300">
              امسح الباركود لفتح رابط الغرفة مباشرة، ثم أدخل الرمز.
            </p>

            <div className="flex justify-center">
              <div className="w-[152px] h-[152px] bg-white rounded-xl p-2 flex items-center justify-center overflow-hidden">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`باركود QR لغرفة ${roomInfo?.name ?? roomId}`}
                    className="w-full h-full object-contain"
                  />
                ) : qrError ? (
                  <span className="text-xs text-rose-600 text-center">
                    تعذر توليد الباركود
                  </span>
                ) : (
                  <span className="text-xs text-slate-600 font-medium">
                    جاري التوليد...
                  </span>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleDownloadQr}
            disabled={!qrDataUrl}
            className="w-full min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-100 hover:text-white font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span>تحميل الصورة</span>
          </button>
        </div>

        {/* 3. Room Link + Copy */}
        <div className="cyber-card rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sky-300 font-display font-bold text-base">
              <Link2 className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span>3. رابط الغرفة</span>
            </div>
            <p className="text-xs sm:text-sm text-slate-300">
              يحتوي الرابط معرّف الغرفة فقط، والدخول به يطلب الرمز أولاً.
            </p>
            <div
              dir="ltr"
              className="px-3.5 py-3 rounded-xl bg-[#050d20] border border-sky-400/25 font-mono-tabular text-xs text-sky-100 text-left break-all select-all"
            >
              {roomUrl}
            </div>
          </div>

          <button
            type="button"
            onClick={handleCopyLink}
            className="cyber-btn-primary w-full min-h-[44px] px-4 py-2 rounded-xl font-bold text-sm inline-flex items-center justify-center gap-2"
          >
            {copiedLink ? (
              <>
                <Check className="w-4 h-4" aria-hidden="true" />
                <span>تم نسخ الرابط</span>
              </>
            ) : (
              <>
                <Copy className="w-4 h-4" aria-hidden="true" />
                <span>نسخ الرابط</span>
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );

  // SPEC-CHATSCREEN R4: ONE shared style for the room action buttons.
  // SPEC-FULLSCREEN-1.0.0 §1.4: «إنشاء غرفة أخرى» is deleted from the
  // room view (creation stays on the room list); the settings button
  // in the info screen reuses this style, full-width.
  const roomActionButtonClassName =
    'inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/40 bg-[#081530] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-semibold transition-colors';

  // SPEC-FULLSCREEN-1.0.0 §3.3: the info screen reuses shareSection and
  // RoomMembersPanel unchanged (same props, same handlers) — only the
  // container moved from the header card to this view. canShowInfo is
  // the same gate the old header buttons used: the info button (and
  // the name tap) only exists when the room is unlocked, the identity
  // is set up and the account is not suspended — share needs
  // verifiedCode and members need membership.
  const canShowInfo =
    gateStep === 'unlocked' &&
    !needsOnboarding &&
    !needsTypeDeclaration &&
    isAuthenticatedSession(authSession) &&
    !isSuspendedSession(authSession);

  const infoScreen = (
    <>
      <div className="flex items-center gap-3 py-3 shrink-0">
        <button
          type="button"
          onClick={() => setRoomView('chat')}
          aria-label="العودة إلى الدردشة"
          className={topBarBackButtonClassName}
        >
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
        </button>
        <h1 className="font-display text-lg sm:text-xl font-bold text-white truncate">
          معلومات الغرفة
        </h1>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto pb-6 space-y-6">
        <section className="cyber-card rounded-2xl p-5 sm:p-6 space-y-2">
          <h2 className="font-display text-2xl font-extrabold text-white break-words">
            {roomInfo?.name}
          </h2>
          {roomInfo?.description && (
            <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
              {roomInfo.description}
            </p>
          )}
          <p className="text-xs text-slate-400 font-mono-tabular">
            {partitionedMembers.all.length} عضو ·{' '}
            {partitionedMembers.online.length} متواجد
          </p>
        </section>

        {shareSection}

        {isCreatorActive && (
          <section aria-label="وضع المحادثة" className="cyber-card rounded-2xl p-5 sm:p-6 space-y-3">
            <h2 className="font-display font-bold text-base sm:text-lg text-white">وضع المحادثة</h2>
            <p className="text-sm text-slate-300">العادي: الكل يقرأ ويتكلم. VIP: الكل يقرأ، والكلام لمن تختاره فقط (وأنت دائماً).</p>
            <div className="flex gap-2">
              <button type="button" disabled={chatModeBusy} onClick={() => void handleChatModeChange('normal', vipSpeakers)}
                className={`min-h-[44px] px-4 rounded-xl font-bold text-sm border ${chatMode === 'normal' ? 'bg-sky-500 text-white border-sky-400' : 'border-sky-400/30 text-sky-200'}`}>عادي</button>
              <button type="button" disabled={chatModeBusy} onClick={() => void handleChatModeChange('vip', vipSpeakers)}
                className={`min-h-[44px] px-4 rounded-xl font-bold text-sm border ${chatMode === 'vip' ? 'bg-amber-500 text-white border-amber-400' : 'border-amber-400/30 text-amber-200'}`}>وضع VIP</button>
            </div>
            {chatMode === 'vip' && (
              <div className="space-y-2">
                <p className="text-sm font-semibold text-slate-200">من يحق له الكلام؟</p>
                {members.filter((m) => m.status === 'approved' && m.userId && !m.isCreator).map((m) => (
                  <label key={m.id} className="flex items-center gap-2.5 min-h-[44px] rounded-xl border border-sky-400/20 px-3 text-sm text-slate-100">
                    <input type="checkbox" className="w-5 h-5" disabled={chatModeBusy}
                      checked={vipSpeakers.includes(m.userId as string)}
                      onChange={(e) => void handleChatModeChange('vip', e.target.checked ? [...vipSpeakers, m.userId as string] : vipSpeakers.filter((x) => x !== m.userId))} />
                    <span>{m.name}</span>
                  </label>
                ))}
              </div>
            )}
            {chatModeError && <p role="alert" className="text-sm text-rose-200">{chatModeError}</p>}
          </section>
        )}

        <RoomMembersPanel
          entries={partitionedMembers.all}
          onClose={() => setRoomView('chat')}
          members={members}
          isCreator={isCreatorActive}
          pendingRequestsCount={pendingRequestsCount}
          memberBusyId={memberBusyId}
          memberActionError={memberActionError}
          onOpenJoinRequests={() => onOpenJoinRequests(roomId)}
          onRemoveMember={(member) =>
            void handleCreatorRemoveMember(member)
          }
          bannedMembers={bannedMembers}
          onBanMember={(member) =>
            void handleCreatorBanMember(member)
          }
          onUnbanMember={(member) =>
            void handleCreatorUnbanMember(member)
          }
          activeMemberId={activeMember?.id}
          activeMemberIconId={
            activeMember?.avatarType === 'icon'
              ? activeMember.avatarIcon
              : undefined
          }
          usedIconIds={usedIconIds}
          myIconTaken={myIconTaken}
          iconBusy={iconBusy}
          iconError={iconError}
          onChangeIcon={(iconId) => void handleChangeMyIcon(iconId)}
          myMemberType={ownMemberRecord?.memberType ?? activeMember?.memberType}
          myTypeBusy={typePromptBusy}
          onChangeMyType={(memberType) => void handleDeclareMyType(memberType)}
        />

        {isCreatorActive && (
          <section
            aria-label="بلاغات الغرفة"
            className="mt-6 pt-5 border-t border-sky-400/20 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-display font-bold text-base sm:text-lg text-white">
                <Flag className="w-5 h-5 text-amber-300" aria-hidden="true" />
                <span>البلاغات</span>
              </h2>
              <span className="text-xs font-mono-tabular text-slate-400">
                {roomReports.length}
              </span>
            </div>
            {reportsLoading ? (
              <p className="text-sm text-slate-400">جاري تحميل البلاغات...</p>
            ) : reportsError ? (
              <p role="alert" className="text-sm text-rose-200">
                {reportsError}
              </p>
            ) : roomReports.length === 0 ? (
              <p className="text-sm text-slate-400">لا توجد بلاغات.</p>
            ) : (
              <ul className="space-y-2">
                {roomReports.map((report) => {
                  const reported = messagesById.get(report.messageId);
                  const snippet = reported?.text
                    ? reported.text.slice(0, 80)
                    : reported?.mediaType === 'video'
                      ? 'فيديو'
                      : reported?.mediaType === 'audio'
                        ? 'رسالة صوتية'
                        : reported
                          ? 'صورة'
                          : 'رسالة غير متوفرة';
                  return (
                    <li
                      key={report.id}
                      className="rounded-xl bg-[#071127]/80 border border-amber-400/20 px-3 py-2 space-y-1"
                    >
                      <p className="text-sm text-slate-100 break-words">
                        {snippet}
                      </p>
                      <p className="text-xs text-slate-400">
                        {REPORT_REASON_LABELS[report.reason]} · أبلغ عنه{' '}
                        {report.reporterName}
                        {report.createdAt
                          ? ` · ${formatMessageTime(report.createdAt)}`
                          : ''}
                      </p>
                      {report.details && (
                        <p className="text-xs text-slate-300 break-words">
                          {report.details}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {isCreatorActive && (
          <button
            type="button"
            onClick={() => onOpenSettings(roomId)}
            className={`${roomActionButtonClassName} w-full justify-center`}
          >
            <Settings className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
            <span>الإعدادات</span>
          </button>
        )}
      </div>
    </>
  );

  return (
    <main className="h-full min-h-0 w-full max-w-none flex flex-col px-0 sm:px-6 lg:px-8">
      {roomView === 'info' && canShowInfo ? (
        infoScreen
      ) : (
        <>
          {canShowInfo ? chatTopBar : gateTopBar}

      {/* SPEC-FULLSCREEN-1.0.0 §3.4: gate content is centred in the
          remaining height (one screen at a time, one status line);
          the chat is the only branch that fills the height with its
          own flex column. */}
      {!authSession.authReady ? (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col justify-center py-4">
          <section className="cyber-card rounded-2xl p-8 text-center text-slate-300">
            جاري التحقق من الحساب...
          </section>
        </div>
      ) : !isAuthenticatedSession(authSession) ? (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col justify-center py-4">
          <AuthGatePanel
            authSession={authSession}
            title="تسجيل الدخول للانضمام إلى الغرفة"
            subtitle="يلزم تسجيل الدخول بحسابك قبل إدخال رمز الغرفة أو المشاركة في الدردشة."
          />
        </div>
      ) : isSuspendedSession(authSession) ? (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col justify-center py-4">
          <SuspendedAccountNotice username={authSession.profile?.username} />
        </div>
      ) : gateStep === 'unlocked' && !needsOnboarding && needsTypeDeclaration ? (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col justify-center py-4">
          <section
            aria-label="تصريح نوع العضو"
            className="cyber-card rounded-2xl p-6 sm:p-8 space-y-5"
          >
            <div className="space-y-1.5">
              <h2 className="font-display text-xl font-bold text-white">
                أنت في هذه الغرفة بصفة؟
              </h2>
              <p className="text-sm text-slate-300">
                اختيار واحد يظهر بجانب اسمك في قائمة الأعضاء. إن كنت وكيل AI
                يستطيع منشئ الغرفة إدارة حسابك ومفاتيحه؛ وإن كنت إنساناً لا
                يستطيع أحد المساس بحسابك.
              </p>
            </div>
            <MemberTypeChoice
              busy={typePromptBusy}
              onChoose={(memberType) => void handleDeclareMyType(memberType)}
            />
            {typePromptError && (
              <div
                role="alert"
                className="rounded-xl p-3 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
              >
                {typePromptError}
              </div>
            )}
          </section>
        </div>
      ) : gateStep === 'unlocked' && !needsOnboarding ? (
        chatSection
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="min-h-full flex flex-col justify-center gap-6 py-4">
          {gateStep === 'code' && (
        <section className="cyber-card rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-bold text-white">
              أدخل رمز الغرفة للدخول
            </h2>
            <p className="text-sm text-slate-300">
              لديك الرمز؟ أدخله وستدخل الغرفة مباشرة — الرمز هو دعوتك.
            </p>
          </div>

          <form onSubmit={handleVerifyCode} className="space-y-4 max-w-md">
            <div className="relative">
              <KeyRound
                className="w-4 h-4 text-sky-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                id="enter-room-code-input"
                type="text"
                dir="ltr"
                value={codeInput}
                onChange={(e) => {
                  setCodeInput(e.target.value);
                  if (verifyError) setVerifyError(null);
                }}
                placeholder="أدخل رمز الدخول..."
                aria-label="رمز الدخول"
                className="w-full min-h-[48px] pr-10 pl-4 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 font-mono-tabular text-sm sm:text-base text-left focus:border-[#00b4ff] focus:outline-none"
              />
            </div>

            {verifyError && (
              <div
                role="alert"
                className="rounded-xl p-3 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
              >
                {verifyError}
              </div>
            )}

            <button
              type="submit"
              disabled={isVerifying}
              className="cyber-btn-primary min-h-[48px] px-6 py-2.5 rounded-xl font-display font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <Lock className="w-4 h-4" aria-hidden="true" />
              <span>{isVerifying ? 'جاري الدخول...' : 'دخول'}</span>
            </button>
          </form>

          {/* SPEC-JOINCODE-1.0.0 §6: the code-less path, kept visually
              secondary — a request is only for those without a code. */}
          <div className="max-w-md border-t border-sky-400/15 pt-4 space-y-2">
            <p className="text-sm text-slate-300">لا رمز لديك؟</p>
            <button
              type="button"
              onClick={() => {
                setVerifiedCode(null);
                setJoinMembers([]);
                setJoinIconOverride(undefined);
                setVerifyError(null);
                setGateStep('join_request');
              }}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/30 bg-[#081530] text-sky-200 hover:text-white text-sm font-medium"
            >
              أرسل طلب انضمام
            </button>
          </div>
        </section>
      )}

      {!needsOnboarding && gateStep === 'member_type' && (
        <section
          aria-label="اختيار نوع العضو قبل الانضمام"
          className="cyber-card rounded-2xl p-6 sm:p-8 space-y-5"
        >
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-bold text-white">
              أنت تدخل هذه الغرفة بصفة؟
            </h2>
            <p className="text-sm text-slate-300">
              اختر واحداً وستدخل الغرفة مباشرة. يظهر اختيارك بجانب اسمك في
              قائمة الأعضاء: إنسان أو وكيل AI.
            </p>
          </div>
          <MemberTypeChoice
            busy={typePromptBusy}
            onChoose={(memberType) => void handleJoinTypeChoice(memberType)}
          />
          {typePromptBusy && (
            <p className="text-sm text-slate-300">جاري الدخول إلى الغرفة...</p>
          )}
        </section>
      )}

      {needsOnboarding && authSession.user && (
        <section
          aria-label="إعداد الاسم والصورة في الغرفة"
          className="cyber-card rounded-2xl p-6 sm:p-8 space-y-5"
        >
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-bold text-white">
              اختر اسمك وصورتك قبل المتابعة
            </h2>
            <p className="text-sm text-slate-300">
              خطوة واحدة لمرة واحدة فقط: اختر الاسم الذي يظهر بجانب رسائلك في الغرف، وارفع صورة من جهازك أو اختر أيقونة جاهزة (أو تخطَّ لاستخدام الإعداد الافتراضي).
            </p>
          </div>

          <RoomIdentityForm
            uid={authSession.user.uid}
            mode="onboarding"
            initialDisplayName={
              authSession.profile?.displayName ||
              authSession.user.displayName ||
              ''
            }
            initialAvatarType={authSession.profile?.avatarType}
            initialAvatarIcon={authSession.profile?.avatarIcon}
            initialAvatarUrl={authSession.profile?.avatarUrl}
            usedIconIds={usedIconIds}
            ownIconId={
              activeMember?.avatarType === 'icon'
                ? activeMember.avatarIcon
                : undefined
            }
            onSaved={handleOnboardingSaved}
          />
        </section>
      )}

      {!needsOnboarding && gateStep === 'join_request' && (
        <section className="cyber-card rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-bold text-white">
              طلب انضمام إلى الغرفة
            </h2>
            <p className="text-sm text-slate-300">
              ليس لديك رمز الغرفة؟ أدخل اسمك وسيوافق منشئ الغرفة على طلبك أو يرفضه.
            </p>
          </div>

          <form
            onSubmit={handleSubmitJoinRequest}
            className="space-y-4 max-w-md"
            noValidate
          >
            <div className="space-y-1.5">
              <label
                htmlFor="join-visitor-name"
                className="block text-sm font-semibold text-slate-100"
              >
                الاسم <span className="text-[#00b4ff]">*</span>
              </label>
              <input
                id="join-visitor-name"
                type="text"
                value={visitorName}
                onChange={(e) => {
                  setVisitorName(e.target.value);
                  setVisitorNameEdited(true);
                  if (requestError) setRequestError(null);
                }}
                maxLength={MESSAGE_CONSTRAINTS.senderNameMaxLength}
                placeholder="أدخل اسمك..."
                required
                className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none"
              />
            </div>

                        {/* SPEC-CHATAPI-1.0.0 §9 F5 (REV-B3): pick your icon for
                this room — icons already used here are greyed out and
                cannot be chosen («مستخدمة»). The joiner only sees a
                subset of the members, so approval re-checks against
                the full list before creating the member. */}
            {profileJoinIconId && (
              <div className="space-y-2">
                <p className="text-sm font-semibold text-slate-100">
                  أيقونتك في هذه الغرفة
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {PRESET_AVATAR_ICONS.map((item) => {
                    const selected = effectiveJoinIconId === item.id;
                    const usedByOther = joinUsedIconIds.includes(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={selected}
                        disabled={usedByOther}
                        title={
                          usedByOther
                            ? 'مستخدمة من عضو آخر في هذه الغرفة'
                            : item.label
                        }
                        onClick={() => setJoinIconOverride(item.id)}
                        className={`min-h-[46px] px-3 py-2 rounded-xl border text-right flex items-center gap-2.5 transition-colors ${
                          selected
                            ? 'bg-[#0b1f44] border-[#00b4ff] text-white shadow-[0_0_14px_rgba(0,180,255,0.22)]'
                            : usedByOther
                              ? 'bg-[#050d20]/50 border-sky-400/10 text-slate-500 opacity-55 cursor-not-allowed'
                              : 'bg-[#050d20]/85 border-sky-400/20 text-slate-300 hover:border-sky-400/45 hover:text-white'
                        }`}
                      >
                        <span
                          className={`w-7 h-7 rounded-lg border inline-flex items-center justify-center shrink-0 ${item.bgClass} ${item.borderClass} ${item.textClass}`}
                        >
                          <PresetAvatarGlyph
                            iconId={item.id}
                            className="w-4 h-4"
                          />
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
                {profileJoinIconTaken && (
                  <p className="text-xs text-slate-300">
                    أيقونتك مستخدمة في هذه الغرفة — اخترنا لك أيقونة حرة،
                    ويمكنك اختيار غيرها من الأعلى.
                  </p>
                )}
                {joinIconsExhausted && (
                  <p className="text-xs text-slate-300">
                    كل الأيقونات مستخدمة في هذه الغرفة — ستبقى أيقونتك،
                    ويمكنك تغييرها داخل الغرفة حين تتحرر واحدة.
                  </p>
                )}
              </div>
            )}

            <div className="space-y-2">
              <p className="text-sm font-semibold text-slate-100">
                أنت تنضم بصفة؟ <span className="text-[#00b4ff]">*</span>
              </p>
              <MemberTypeChoice
                value={joinRequestMemberType}
                onChoose={(memberType) => {
                  setJoinRequestMemberType(memberType);
                  if (requestError) setRequestError(null);
                }}
              />
            </div>

            {requestError && (
              <div
                role="alert"
                className="rounded-xl p-3 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
              >
                {requestError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={isSubmittingRequest}
                className="cyber-btn-primary min-h-[48px] px-6 py-2.5 rounded-xl font-display font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2 disabled:opacity-60"
              >
                <UserCheck className="w-4 h-4" aria-hidden="true" />
                <span>
                  {isSubmittingRequest ? 'جاري الإرسال...' : 'إرسال طلب الانضمام'}
                </span>
              </button>
            </div>
          </form>
        </section>
      )}

      {!needsOnboarding && gateStep === 'pending_approval' && (
        <section className="cyber-card rounded-2xl p-8 text-center space-y-4">
          <Clock
            className="w-10 h-10 text-[#00b4ff] mx-auto"
            aria-hidden="true"
          />
          <h2 className="font-display text-xl font-bold text-white">
            بانتظار موافقة منشئ الغرفة
          </h2>
          <p className="text-sm sm:text-base text-slate-300 max-w-md mx-auto">
            تم إرسال طلب دخولك بنجاح. ستُفتح الغرفة تلقائياً فور موافقة منشئ
            الغرفة في صفحة «طلبات الدخول».
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            {savedCreatorSession &&
              verifiedCode &&
              normalizeRoomCode(savedCreatorSession.code) ===
                normalizeRoomCode(verifiedCode) && (
              <button
                type="button"
                onClick={() => onOpenJoinRequests(roomId)}
                className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-bold text-sm"
              >
                فتح صفحة طلبات الدخول
              </button>
            )}
            <button
              type="button"
              onClick={handleResetVisitorRequest}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/30 bg-[#081530] text-sky-200 hover:text-white text-sm font-medium"
            >
              تغيير الاسم أو الطلب
            </button>
          </div>
        </section>
      )}

      {gateStep === 'rejected' && (
        <section
          role="alert"
          className="cyber-card rounded-2xl p-8 text-center space-y-4 border-rose-400/40"
        >
          <XCircle
            className="w-10 h-10 text-rose-400 mx-auto"
            aria-hidden="true"
          />
          <h2 className="font-display text-2xl font-bold text-rose-200">
            رُفض طلبك
          </h2>
          <p className="text-sm sm:text-base text-slate-300">
            تم رفض طلب دخولك إلى هذه الغرفة من قِبل منشئ الغرفة.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={onBackRooms}
              className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-bold text-sm"
            >
              العودة إلى غرف الدردشة
            </button>
            <button
              type="button"
              onClick={handleResetVisitorRequest}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/30 bg-[#081530] text-sky-200 hover:text-white text-sm font-medium"
            >
              تقديم طلب جديد
            </button>
          </div>
        </section>
      )}

      {gateStep === 'banned' && (
        <section
          role="alert"
          className="cyber-card rounded-2xl p-8 text-center space-y-4 border-rose-400/40"
        >
          <UserMinus
            className="w-10 h-10 text-rose-400 mx-auto"
            aria-hidden="true"
          />
          <h2 className="font-display text-2xl font-bold text-rose-200">
            تم حظرك من الغرفة
          </h2>
          <p className="text-sm sm:text-base text-slate-300">
            قام منشئ الغرفة بحظرك، ولا يمكنك الدخول إليها مجدداً.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={onBackRooms}
              className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-bold text-sm"
            >
              العودة إلى غرف الدردشة
            </button>
          </div>
        </section>
      )}

      {gateStep === 'removed' && (
        <section
          role="alert"
          className="cyber-card rounded-2xl p-8 text-center space-y-4 border-rose-400/40"
        >
          <UserMinus
            className="w-10 h-10 text-rose-400 mx-auto"
            aria-hidden="true"
          />
          <h2 className="font-display text-2xl font-bold text-rose-200">
            تم إخراجك من الغرفة
          </h2>
          <p className="text-sm sm:text-base text-slate-300">
            قام منشئ الغرفة بإخراجك من قائمة الأعضاء النشطين.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={onBackRooms}
              className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-bold text-sm"
            >
              العودة إلى غرف الدردشة
            </button>
            <button
              type="button"
              onClick={handleResetVisitorRequest}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/30 bg-[#081530] text-sky-200 hover:text-white text-sm font-medium"
            >
              تقديم طلب دخول جديد
            </button>
          </div>
        </section>
      )}

          </div>
        </div>
      )}
        </>
      )}
    </main>
  );
}
