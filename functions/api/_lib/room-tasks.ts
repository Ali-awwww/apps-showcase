// Room tasks (migration 0015, Ali 2026-12-12): the room creator
// designates one member as the task source (rooms.task_source_uid,
// set via PATCH /api/rooms/{id}/settings, creator only). When that
// member sends a message mentioning (@) other approved members, one
// task is created per mentioned member. The assignee marks each
// task done/pending («مهامي»); the creator AND the task source see
// the full list with completion status (who, text, done/pending,
// when done). A plain member only ever sees their own tasks.
//
// Creation hooks into afterMessageWritten — the one shared
// post-write step for the web send, /api/notify and the ChatAPI
// bot-token send — so every path creates tasks identically, and
// task.created is then fanned out to each assignee's own webhooks
// (their inbox receives it like message.created).
//
// Reads/toggle accept a Firebase ID token (web) or a ChatAPI bot
// token scoped to the room (an AI assignee reads its tasks and
// marks them done via API), with live membership checked either way.
import { isStoreError, type ChatStore, type FirestoreDoc } from './chat-store.ts';
import { isApprovedMemberOrCreator } from './membership.ts';
import {
  resolveChatStore,
  sha256Hex,
  verifyCaller,
  type GuardDeps,
} from './notify-guard.ts';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
// Same mention ceiling as the send path (max 10 mentions/message).
export const MAX_TASKS_PER_MESSAGE = 10;
// List cap: newest tasks first; the panel is a working list, not an
// archive (old done tasks fall off the end of the list).
export const ROOM_TASKS_LIST_LIMIT = 200;

export interface RoomTasksResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface RoomTasksDeps extends GuardDeps {
  kv?: any;
}

function err(status: number, error: string): RoomTasksResult {
  return { status, payload: { ok: false, error } };
}

function iso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

export interface RoomTaskRecord {
  id: string;
  messageId: string;
  sourceUid: string;
  sourceName: string;
  assigneeUid: string;
  assigneeName: string;
  text: string;
  status: 'pending' | 'done';
  createdAt: string | null;
  doneAt: string | null;
}

export function roomTaskRecord(doc: FirestoreDoc): RoomTaskRecord {
  const d = doc.data;
  return {
    id: doc.id,
    messageId: typeof d.messageId === 'string' ? d.messageId : '',
    sourceUid: typeof d.sourceUid === 'string' ? d.sourceUid : '',
    sourceName: typeof d.sourceName === 'string' ? d.sourceName : '',
    assigneeUid: typeof d.assigneeUid === 'string' ? d.assigneeUid : '',
    assigneeName: typeof d.assigneeName === 'string' ? d.assigneeName : '',
    text: typeof d.text === 'string' ? d.text : '',
    status: d.status === 'done' ? 'done' : 'pending',
    createdAt: iso(d.createdAt),
    doneAt: d.status === 'done' ? iso(d.doneAt) : null,
  };
}

// Deterministic id per (room, message, assignee): a retried
// post-write hook (send + notify, dedupe expiry) can never create
// the same task twice — the store create is create-if-absent.
export async function roomTaskId(
  roomId: string,
  messageId: string,
  assigneeUid: string
): Promise<string> {
  const hash = await sha256Hex(`${roomId}:${messageId}:${assigneeUid}`);
  return `task_${hash.slice(0, 32)}`;
}

export interface TaskSourceMessage {
  id: string;
  senderUid: string;
  senderName: string;
  text?: string;
  mentions?: string[];
}

// Create tasks from one stored message. Returns the tasks that were
// NEWLY created (for the task.created fan-out); an empty array when
// the room has no task source, the sender is not the source, or the
// message mentions nobody new. Mentions are re-checked against the
// approved member list (the notify path carries a stored message
// whose mentions were resolved at send time; a member removed since
// must not receive a task). Self-mentions never become tasks.
export async function createTasksFromMessage(
  store: ChatStore,
  roomId: string,
  message: TaskSourceMessage,
  nowMs: number
): Promise<RoomTaskRecord[]> {
  const text = typeof message.text === 'string' ? message.text.trim() : '';
  const mentions = [
    ...new Set(
      (Array.isArray(message.mentions) ? message.mentions : []).filter(
        (m): m is string =>
          typeof m === 'string' && ID_PATTERN.test(m) && m !== message.senderUid
      )
    ),
  ].slice(0, MAX_TASKS_PER_MESSAGE);
  if (!text || mentions.length === 0 || !message.senderUid) return [];
  const room = await store.getRoom(roomId);
  if (!room) return [];
  const taskSourceUid =
    typeof room.data.taskSourceUid === 'string' && room.data.taskSourceUid
      ? room.data.taskSourceUid
      : null;
  if (!taskSourceUid || taskSourceUid !== message.senderUid) return [];
  const members = await store.listRoomMembers(roomId);
  const approvedNameByUid = new Map<string, string>();
  for (const m of members) {
    if (m.data.status !== 'approved') continue;
    const uid = typeof m.data.userId === 'string' ? m.data.userId : '';
    if (uid && !approvedNameByUid.has(uid)) {
      approvedNameByUid.set(
        uid,
        typeof m.data.name === 'string' && m.data.name ? m.data.name : uid
      );
    }
  }
  // The creator may have no member doc (defect-3 shape) yet still be
  // mentioned as an approved member by definition.
  const creatorUid =
    typeof room.data.creatorUid === 'string' ? room.data.creatorUid : '';
  if (creatorUid && !approvedNameByUid.has(creatorUid)) {
    approvedNameByUid.set(creatorUid, creatorUid);
  }
  const created: RoomTaskRecord[] = [];
  for (const assigneeUid of mentions) {
    const assigneeName = approvedNameByUid.get(assigneeUid);
    if (!assigneeName) continue;
    const taskId = await roomTaskId(roomId, message.id, assigneeUid);
    const data: Record<string, unknown> = {
      messageId: message.id,
      sourceUid: message.senderUid,
      sourceName: message.senderName || message.senderUid,
      assigneeUid,
      assigneeName,
      text,
      status: 'pending',
      createdAt: new Date(nowMs),
      updatedAt: new Date(nowMs),
    };
    if (await store.createRoomTask(roomId, taskId, data)) {
      created.push(roomTaskRecord({ id: taskId, data }));
    }
  }
  return created;
}

// Shared caller gate for list/toggle: ID token or room-scoped bot
// token, then live approved membership (creator included).
async function requireTaskCaller(
  env: any,
  roomIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomTasksDeps
): Promise<
  | { ok: true; store: ChatStore; roomId: string; uid: string; room: FirestoreDoc }
  | { ok: false; result: RoomTasksResult }
> {
  const store = await resolveChatStore(env, deps);
  if (!store) return { ok: false, result: err(503, 'الخدمة غير مهيأة حالياً.') };
  const roomId = (roomIdRaw ?? '').trim();
  if (!ID_PATTERN.test(roomId)) {
    return { ok: false, result: err(400, 'معرّف الغرفة غير صالح.') };
  }
  const caller = await verifyCaller(authHeader, env, deps);
  if (!caller) return { ok: false, result: err(401, 'يلزم تسجيل الدخول أولاً.') };
  if (
    caller.kind === 'bot-token' &&
    !(caller.tokenRooms ?? []).includes(roomId)
  ) {
    return { ok: false, result: err(403, 'هذه الغرفة خارج نطاق الرمز.') };
  }
  const room = await store.getRoom(roomId);
  if (!room) return { ok: false, result: err(404, 'الغرفة غير موجودة.') };
  if (!(await isApprovedMemberOrCreator(store, roomId, caller.uid, room))) {
    return { ok: false, result: err(403, 'لست عضواً معتمداً في هذه الغرفة.') };
  }
  return { ok: true, store, roomId, uid: caller.uid, room };
}

function taskSourceUidOf(room: FirestoreDoc): string | null {
  return typeof room.data.taskSourceUid === 'string' && room.data.taskSourceUid
    ? room.data.taskSourceUid
    : null;
}

// --- GET /api/rooms/{id}/tasks -------------------------------------------------
// Everyone approved gets their own tasks + pending count. The full
// list (allTasks) goes ONLY to the creator and the task source —
// the same completion-status view for both.
export async function handleListRoomTasks(
  env: any,
  roomIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomTasksDeps = {}
): Promise<RoomTasksResult> {
  try {
    const gate = await requireTaskCaller(env, roomIdRaw, authHeader, deps);
    if (!gate.ok) return gate.result;
    const { store, roomId, uid, room } = gate;
    const taskSourceUid = taskSourceUidOf(room);
    const isCreator = room.data.creatorUid === uid;
    const isTaskSource = taskSourceUid !== null && taskSourceUid === uid;
    const docs = await store.listRoomTasks(roomId, ROOM_TASKS_LIST_LIMIT);
    const all = docs.map(roomTaskRecord);
    const myTasks = all.filter((t) => t.assigneeUid === uid);
    return {
      status: 200,
      payload: {
        ok: true,
        roomId,
        taskSourceUid,
        isCreator,
        isTaskSource,
        myTasks,
        myPendingCount: myTasks.filter((t) => t.status === 'pending').length,
        allTasks: isCreator || isTaskSource ? all : null,
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل المهام حالياً.');
    throw e;
  }
}

// --- PATCH /api/rooms/{id}/tasks/{taskId} --------------------------------------
// Body { status: 'done' | 'pending' }. Only the assignee toggles —
// not the creator, not the task source, not another member.
export async function handleToggleRoomTask(
  env: any,
  roomIdRaw: string,
  taskIdRaw: string,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomTasksDeps = {}
): Promise<RoomTasksResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const gate = await requireTaskCaller(env, roomIdRaw, authHeader, deps);
    if (!gate.ok) return gate.result;
    const { store, roomId, uid } = gate;
    const taskId = (taskIdRaw ?? '').trim();
    if (!ID_PATTERN.test(taskId)) {
      return err(400, 'معرّف المهمة غير صالح.');
    }
    if (body?.status !== 'done' && body?.status !== 'pending') {
      return err(400, 'حالة المهمة غير صالحة (done أو pending).');
    }
    const task = await store.getRoomTask(roomId, taskId);
    if (!task) return err(404, 'المهمة غير موجودة.');
    if (task.data.assigneeUid !== uid) {
      return err(403, 'هذه المهمة ليست لك — صاحبها فقط يغيّر حالتها.');
    }
    const status = body.status;
    const patch: Record<string, unknown> = {
      status,
      doneAt: status === 'done' ? new Date(nowMs) : null,
      updatedAt: new Date(nowMs),
    };
    const ok = await store.patchRoomTask(roomId, taskId, patch);
    if (!ok) return err(503, 'تعذر تحديث المهمة حالياً.');
    return {
      status: 200,
      payload: {
        ok: true,
        task: roomTaskRecord({
          id: taskId,
          data: { ...task.data, ...patch },
        }),
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحديث المهمة حالياً.');
    throw e;
  }
}
