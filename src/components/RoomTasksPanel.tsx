import { ArrowRight, Check, ClipboardList, Clock, Hourglass, Pencil, RotateCcw, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { RoomTaskRecord, RoomTasksResult } from '../services/rooms';

type Filter = 'all' | 'pending' | 'pending_review' | 'done';
type TaskStatus = RoomTaskRecord['status'];

function fmt(date: Date | null): string {
  if (!date) return '';
  return date.toLocaleString('ar', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function StatusPill({ status }: { status: TaskStatus }) {
  return status === 'pending_review' ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-sky-400/15 border border-sky-400/40 px-2 py-0.5 text-[11px] font-bold text-sky-200 shrink-0">
      <Hourglass className="w-3 h-3" aria-hidden="true" /> بانتظار الاعتماد
    </span>
  ) : status === 'done' ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/15 border border-emerald-400/40 px-2 py-0.5 text-[11px] font-bold text-emerald-200 shrink-0">
      <Check className="w-3 h-3" aria-hidden="true" /> منجزة
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/15 border border-amber-400/40 px-2 py-0.5 text-[11px] font-bold text-amber-200 shrink-0">
      <Clock className="w-3 h-3" aria-hidden="true" /> قيد التنفيذ
    </span>
  );
}

function TaskCard({
  task,
  meta,
  action,
}: {
  task: RoomTaskRecord;
  meta: string;
  action?: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const long = task.text.length > 280;
  const done = task.status === 'done';
  return (
    <li
      className={`rounded-2xl border border-s-4 bg-[#071127] px-4 py-3.5 shadow-sm ${
        done
          ? 'border-emerald-400/25 border-s-emerald-400/70 opacity-80'
          : task.status === 'pending_review'
            ? 'border-sky-400/30 border-s-sky-400/80'
            : 'border-sky-400/20 border-s-amber-400/80'
      }`}
    >
      <div className="flex items-center gap-2 flex-wrap">
        <StatusPill status={task.status} />
        <span className="text-xs text-slate-400 truncate">{meta}</span>
        {task.createdAt && (
          <time className="text-[11px] text-slate-500 ms-auto shrink-0">
            {fmt(task.createdAt)}
          </time>
        )}
      </div>
      <p
        dir="auto"
        className={`mt-2.5 text-[15px] leading-7 whitespace-pre-wrap break-words ${
          done ? 'text-slate-400' : 'text-slate-50'
        } ${long && !expanded ? 'line-clamp-4' : ''}`}
      >
        {task.text}
      </p>
      {long && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-1.5 min-h-[36px] text-sm font-semibold text-sky-300 hover:text-sky-200"
        >
          {expanded ? 'إظهار أقل' : 'قراءة المهمة كاملة'}
        </button>
      )}
      {(action || (done && task.doneAt)) && (
        <div className="mt-3 flex items-center gap-3 flex-wrap">
          {action}
          {done && task.doneAt && (
            <span className="text-xs text-emerald-300/80">
              أُنجزت {fmt(task.doneAt)}
            </span>
          )}
        </div>
      )}
    </li>
  );
}

export function RoomTasksPanel({
  data,
  loading,
  error,
  busyId,
  isCreator,
  onClose,
  onRetry,
  onAction,
  onEdit,
}: {
  data: RoomTasksResult | null;
  loading: boolean;
  error: string | null;
  busyId: string | null;
  isCreator: boolean;
  onClose: () => void;
  onRetry: () => void;
  onAction: (task: RoomTaskRecord, status: TaskStatus) => void;
  onEdit: (task: RoomTaskRecord, text: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const my = useMemo(
    () =>
      data
        ? [
            ...data.myTasks.filter((t) => t.status === 'pending'),
            ...data.myTasks.filter((t) => t.status === 'pending_review'),
            ...data.myTasks.filter((t) => t.status === 'done'),
          ]
        : [],
    [data]
  );
  const all = useMemo(() => {
    if (!data?.allTasks) return null;
    const sorted = [
      ...data.allTasks.filter((t) => t.status === 'pending_review'),
      ...data.allTasks.filter((t) => t.status === 'pending'),
      ...data.allTasks.filter((t) => t.status === 'done'),
    ];
    return filter === 'all' ? sorted : sorted.filter((t) => t.status === filter);
  }, [data, filter]);
  const pending = data?.myPendingCount ?? 0;
  const myDone = data ? data.myTasks.filter((t) => t.status === 'done').length : 0;
  const myReview = data ? data.myTasks.filter((t) => t.status === 'pending_review').length : 0;

  return (
    <div
      role="dialog"
      aria-label="مهامي"
      className="fixed inset-0 z-50 bg-[#030712] flex flex-col"
    >
      <div className="flex items-center gap-3 px-4 py-3 border-b border-sky-400/20 bg-[#050d20] shrink-0">
        <button
          type="button"
          onClick={onClose}
          aria-label="عودة إلى المحادثة"
          className="min-h-[44px] px-3 py-2 rounded-xl border border-sky-400/30 bg-[#071127] text-slate-200 hover:text-white text-sm font-semibold inline-flex items-center gap-1.5 shrink-0"
        >
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
          <span>عودة</span>
        </button>
        <ClipboardList className="w-5 h-5 text-sky-300 shrink-0" aria-hidden="true" />
        <h2 className="font-display font-bold text-white text-lg truncate">مهامي</h2>
        {data && (
          <div className="ms-auto flex items-center gap-1.5 shrink-0">
            <span className="rounded-full bg-amber-400/15 border border-amber-400/40 px-2.5 py-1 text-xs font-bold text-amber-200">
              {pending} قيد التنفيذ
            </span>
            {myReview > 0 && (
              <span className="rounded-full bg-sky-400/15 border border-sky-400/40 px-2.5 py-1 text-xs font-bold text-sky-200">
                {myReview} بانتظار الاعتماد
              </span>
            )}
            <span className="rounded-full bg-emerald-400/15 border border-emerald-400/40 px-2.5 py-1 text-xs font-bold text-emerald-200">
              {myDone} منجزة
            </span>
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-4 py-4">
        <div className="max-w-3xl mx-auto w-full space-y-7 pb-6">
          {loading ? (
            <p className="text-center text-sm text-slate-300 py-10">جاري تحميل المهام...</p>
          ) : error ? (
            <div
              role="alert"
              className="rounded-2xl p-4 bg-rose-950/60 border border-rose-400/40 text-rose-100 text-sm space-y-3"
            >
              <p>{error}</p>
              <button
                type="button"
                onClick={onRetry}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-rose-300/40 text-rose-100 text-sm font-semibold"
              >
                إعادة المحاولة
              </button>
            </div>
          ) : data ? (
            <>
              <section aria-label="مهامي" className="space-y-3">
                <div className="flex items-baseline gap-2 px-1">
                  <h3 className="font-display font-bold text-white text-base">مهامي</h3>
                  <span className="text-xs text-slate-400">
                    من رسائل مصدر المهام التي يذكرك فيها
                  </span>
                </div>
                {my.length === 0 ? (
                  <p className="rounded-2xl border border-sky-400/15 bg-[#071127] px-4 py-5 text-sm leading-6 text-slate-300">
                    {data.taskSourceUid
                      ? 'لا مهام لك بعد. عندما يذكرك مصدر المهام في رسالة ستظهر مهمتك هنا.'
                      : isCreator
                        ? 'لم تُعيّن مصدر مهام بعد. عيّنه من إعدادات الغرفة، وستتحول رسائله التي تذكر الأعضاء إلى مهام لهم.'
                        : 'لم يعيّن منشئ الغرفة مصدر مهام بعد.'}
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {my.map((task) => (
                      <TaskCard
                        key={task.id}
                        task={task}
                        meta={`من ${task.sourceName}`}
                        action={
                          <button
                            type="button"
                            disabled={busyId === task.id}
                            onClick={() =>
                              onAction(
                                task,
                                task.status === 'pending'
                                  ? 'pending_review'
                                  : 'pending'
                              )
                            }
                            className={`min-h-[44px] px-4 py-2 rounded-xl text-sm font-bold inline-flex items-center gap-1.5 disabled:opacity-50 ${
                              task.status === 'pending'
                                ? 'bg-emerald-500/90 hover:bg-emerald-500 text-white'
                                : 'border border-sky-400/40 bg-[#081530] text-sky-100'
                            }`}
                          >
                            {task.status === 'pending' ? (
                              <>
                                <Check className="w-4 h-4" aria-hidden="true" />
                                تمت — طلب اعتماد الإنجاز
                              </>
                            ) : task.status === 'pending_review' ? (
                              <>
                                <RotateCcw className="w-4 h-4" aria-hidden="true" />
                                سحب طلب الاعتماد
                              </>
                            ) : (
                              <>
                                <RotateCcw className="w-4 h-4" aria-hidden="true" />
                                إعادة إلى قيد التنفيذ
                              </>
                            )}
                          </button>
                        }
                      />
                    ))}
                  </ul>
                )}
              </section>

              {data.allTasks !== null && all !== null && (
                <section aria-label="كل المهام" className="space-y-3">
                  <div className="flex items-center gap-2 px-1 flex-wrap">
                    <h3 className="font-display font-bold text-white text-base">كل المهام</h3>
                    <span className="text-xs text-slate-400">
                      {data.allTasks.filter((t) => t.status === 'done').length} منجزة من{' '}
                      {data.allTasks.length}
                    </span>
                    <div className="ms-auto flex rounded-xl border border-sky-400/25 bg-[#050d20] p-0.5">
                      {(
                        [
                          ['all', 'الكل'],
                          ['pending', 'قيد التنفيذ'],
                          ['pending_review', 'بانتظار الاعتماد'],
                          ['done', 'منجزة'],
                        ] as Array<[Filter, string]>
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => setFilter(value)}
                          aria-pressed={filter === value}
                          className={`min-h-[36px] px-3 rounded-lg text-xs font-bold ${
                            filter === value
                              ? 'bg-sky-500/25 text-sky-100'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {all.length === 0 ? (
                    <p className="rounded-2xl border border-sky-400/15 bg-[#071127] px-4 py-5 text-sm text-slate-300">
                      لا مهام في هذا القسم.
                    </p>
                  ) : (
                    <ul className="space-y-2.5">
                      {all.map((task) => (
                        <TaskCard
                          key={task.id}
                          task={task}
                          meta={`على ${task.assigneeName}`}
                          action={
                            data.isTaskSource && task.status !== 'done' ? (
                              <span className="inline-flex items-center gap-2 flex-wrap">
                                {task.status === 'pending_review' && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={busyId === task.id}
                                      onClick={() => onAction(task, 'done')}
                                      className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-bold inline-flex items-center gap-1.5 bg-emerald-500/90 hover:bg-emerald-500 text-white disabled:opacity-50"
                                    >
                                      <Check className="w-4 h-4" aria-hidden="true" />
                                      اعتماد الإنجاز
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busyId === task.id}
                                      onClick={() => onAction(task, 'pending')}
                                      className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-bold inline-flex items-center gap-1.5 border border-rose-400/40 bg-rose-950/50 text-rose-100 disabled:opacity-50"
                                    >
                                      <X className="w-4 h-4" aria-hidden="true" />
                                      رفض — إعادة للمكلّف
                                    </button>
                                  </>
                                )}
                                {editingId === task.id ? (
                                  <span className="flex flex-col gap-2 w-full">
                                    <textarea
                                      value={editText}
                                      onChange={(e) => setEditText(e.target.value)}
                                      rows={4}
                                      dir="auto"
                                      className="w-full rounded-xl border border-sky-400/30 bg-[#050d20] px-3 py-2 text-[15px] leading-7 text-slate-50"
                                    />
                                    <span className="inline-flex gap-2">
                                      <button
                                        type="button"
                                        disabled={busyId === task.id || !editText.trim()}
                                        onClick={() => {
                                          onEdit(task, editText.trim());
                                          setEditingId(null);
                                        }}
                                        className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-bold bg-sky-500/90 hover:bg-sky-500 text-white disabled:opacity-50"
                                      >
                                        حفظ التعديل
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingId(null)}
                                        className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-bold border border-sky-400/40 text-sky-100"
                                      >
                                        إلغاء
                                      </button>
                                    </span>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={busyId === task.id}
                                    onClick={() => {
                                      setEditingId(task.id);
                                      setEditText(task.text);
                                    }}
                                    className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-bold inline-flex items-center gap-1.5 border border-sky-400/40 bg-[#081530] text-sky-100 disabled:opacity-50"
                                  >
                                    <Pencil className="w-4 h-4" aria-hidden="true" />
                                    تعديل المهمة
                                  </button>
                                )}
                              </span>
                            ) : undefined
                          }
                        />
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
  );
}
