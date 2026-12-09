// Cycle 29 — backlog item 267 (MEDIUM): the 4th quick suggestion
// 'هل التطبيقات مجانية؟' invited a question the assistant is FORBIDDEN
// to answer — functions/api/chat.ts:427 orders «لا أعرف، لا توجد معلومات
// عن ذلك في بيانات المنصة ومستودعات GitHub الحالية» for pricing /
// free-vs-paid, which is not in the attached data. A suggestion that can
// only be answered with «لا أعرف» is a UX defect in all 5 cards' chat.
//
// Replacement (chosen): 'ما الفرق بين AW ومشخّص الكراش؟'
//
// Why THIS question is genuinely answerable (verified, not assumed):
// - Both apps are LIVE: 'AW' (repo -AW) and 'مشخّص الكراش' (repo
//   crash-diagnoser) are in APPS_CATALOG, and the system instruction
//   (chat.ts) names exactly these eight apps. The backlog item's example
//   alternative («الفرق بين مساعد المسلم وصديق المسلم») is STALE —
//   both apps retired in cycle 15, so the assistant (instructed to
//   answer only about the eight live apps) could not answer it either.
//   It is rejected here, not used.
// - The comparison is grounded in data the assistant ACTUALLY receives:
//   the JSON table in formatAppsContextJson carries, per app, «الوصف من
//   README» + «المزايا من README» (live README descriptions/features).
//   Both live READMEs were read on GitHub before choosing: AW is a
//   media player (video/music, background audio, playlists), مشخّص
//   الكراش watches app crashes and explains them in Arabic — two
//   «أدوات» apps with clearly different purposes, so a difference CAN
//   be stated from the data. Allowed tasks 1–2 in the system instruction
//   (recommend by name/category/README; explain description/features
//   from README) cover a comparison.
// - The «لا أعرف» rule fires only for info «غير موجودة في البيانات
//   المرفقة» — the two README descriptions ARE in the attached data,
//   so it cannot fire on this question. The table carries NO pricing
//   field at all, which is why the old question was unanswerable.
// - It duplicates none of 1–3 in substance: 1 asks what ONE app does,
//   2 asks how to open ONE app's web version, 3 asks for the latest
//   version; 4 asks for the DIFFERENCE between TWO apps (a choice
//   question, grounded in two READMEs).
//
// Rejected candidates (documented, not silently dropped):
// - The backlog example (مساعد المسلم vs صديق المسلم): retired apps.
// - A size question («ما حجم تطبيق AW؟»): answerable in principle
//   (sizes are in the table and the instruction says they are exact),
//   but it is a single release-fact question, the same substance as
//   suggestion 3 («ما آخر إصدار؟»), and degrades to «غير مرفق» when an
//   app has no release.
// - A download-count question: same single-fact shape as 3, and the
//   count can be «غير متوفر» — a weak answer.
// - Install steps («كيف أثبّت وكيل الهاتف؟»): answerable via allowed
//   task 3, but the same how-to substance as suggestion 2 (how to
//   open/run an app).
// - Features of one app («ما مزايا فيب كودينغ؟»): same substance as
//   suggestion 1 (what a single app does, from its README).
// - Anything about pricing / offline / future dates: named «لا أعرف»
//   cases in chat.ts:427 — the defect this cycle removes.
//
// These tests pin the list from SOURCE (the suggestions render only
// when the window is open, and there is no DOM here: renderToStaticMarkup
// renders the closed state, so the rendered list itself is pinned by
// the extracted array + the map wiring below, following the
// chatbot-minimise.test.ts precedent). The synthetic README values are
// short paraphrases of the two live READMEs — distinct on purpose, so
// the test proves a difference CAN be stated, not that it quotes them.
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { APPS_CATALOG } from '../src/data/apps';
import { GeminiChatbot } from '../src/components/GeminiChatbot';
import {
  buildSystemInstruction,
  formatAppsContextJson,
} from '../functions/api/chat';
import { buildSnapshot } from '../functions/api/_lib/latest';
import type { ReleasesMap, ReadmesMap } from '../src/types/app';

const CHATBOT_SOURCE = readFileSync(
  new URL('../src/components/GeminiChatbot.tsx', import.meta.url),
  'utf8'
);
const CHAT_SOURCE = readFileSync(
  new URL('../functions/api/chat.ts', import.meta.url),
  'utf8'
);

const FORBIDDEN_QUESTION = 'هل التطبيقات مجانية؟';
const REPLACEMENT_QUESTION = 'ما الفرق بين AW ومشخّص الكراش؟';
// Cycle 41, F2: the retired-in-cycle-15 prayer question is live again
// — الرفيق is a prayer app, so 'ما أفضل تطبيق للصلاة؟' is genuinely
// answerable from its live README (prayer times, adhan alerts) and
// returns as the 5th suggestion. See BUILD-41 for the decision.
const PRAYER_QUESTION = 'ما أفضل تطبيق للصلاة؟';

// The first three suggestions, byte-identical to the base — this cycle
// changes ONLY the 4th.
const FIRST_THREE = [
  'ما الذي يفعله وكيل الهاتف؟',
  'كيف أفتح نسخة الويب لسوق قرية أبو جرين؟',
  'ما آخر إصدار؟',
] as const;

const RETIRED_NAMES = [
  'مساعد المسلم',
  'صديق المسلم',
  'مذكر الأذان',
  'سباق المعلومات',
] as const;

// The QUICK_SUGGESTIONS array literal, extracted from source (the
// component renders it verbatim — see the wiring pin below — so the
// extracted list IS the rendered list once the window opens).
function extractSuggestions(source: string): string[] {
  const m = source.match(/const QUICK_SUGGESTIONS = \[([\s\S]*?)\n\];/);
  expect(m).not.toBeNull();
  const body = m![1];
  return [...body.matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

type CtxItem = Parameters<typeof formatAppsContextJson>[0][number];

function ctxItem(overrides: Partial<CtxItem>): CtxItem {
  return {
    repo: '-AW',
    name: 'AW',
    category: 'أدوات',
    githubUrl: 'https://github.com/Ali-awwww/-AW',
    readmeStatus: 'ready',
    readmeExists: true,
    readmeUrl: 'https://github.com/Ali-awwww/-AW#readme',
    readmeDescription: 'مشغل وسائط للفيديو والموسيقى على أندرويد',
    readmeFeatures: ['تشغيل الفيديو والصوت', 'تشغيل صوتي في الخلفية'],
    readmeInstallUsage: null,
    status: 'ready',
    tagName: 'v1.0.0',
    publishedAt: '2026-12-01T00:00:00Z',
    formattedDate: '1 ديسمبر 2026',
    releaseBody: 'إصدار',
    apkUrl: 'https://example.invalid/aw.apk',
    apkSizeBytes: 10000000,
    apkDownloadCount: 10,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    webUrl: null,
    androidScheme: null,
    isNew: false,
    ...overrides,
  };
}

describe('267 — the 4th suggestion is not the forbidden question', () => {
  test('QUICK_SUGGESTIONS has exactly 5 entries', () => {
    expect(extractSuggestions(CHATBOT_SOURCE).length).toBe(5);
  });

  test('suggestions 1–3 are byte-identical to the base', () => {
    const suggestions = extractSuggestions(CHATBOT_SOURCE);
    expect(suggestions.slice(0, 3)).toEqual([...FIRST_THREE]);
  });

  test('the 4th suggestion is the AW / crash-diagnoser comparison', () => {
    const suggestions = extractSuggestions(CHATBOT_SOURCE);
    expect(suggestions[3]).toBe(REPLACEMENT_QUESTION);
    expect(suggestions[3]).not.toBe(FORBIDDEN_QUESTION);
    // The forbidden question must be gone from the component entirely
    // — not just moved elsewhere in the file.
    expect(CHATBOT_SOURCE.includes(FORBIDDEN_QUESTION)).toBe(false);
  });

  test('the 4th suggestion duplicates none of 1–3 in substance', () => {
    const suggestions = extractSuggestions(CHATBOT_SOURCE);
    // A comparison names TWO apps; 1 names one, 2 names one, 3 names
    // none. The 'الفرق بين' marker appears only in the 4th.
    const liveNames = APPS_CATALOG.map((a) => a.name);
    const namedCount = (s: string) =>
      liveNames.filter((n) => s.includes(n)).length;
    expect(namedCount(suggestions[0])).toBe(1);
    expect(namedCount(suggestions[1])).toBe(1);
    expect(namedCount(suggestions[2])).toBe(0);
    expect(namedCount(suggestions[3])).toBe(2);
    expect(suggestions[3].includes('الفرق بين')).toBe(true);
    expect(suggestions.slice(0, 3).some((s) => s.includes('الفرق بين'))).toBe(
      false
    );
    expect(new Set(suggestions).size).toBe(5);
  });

  test('the 5th suggestion is the prayer question, naming صديق المسلم (restored 2026-12-09)', () => {
    const suggestions = extractSuggestions(CHATBOT_SOURCE);
    expect(suggestions[4]).toBe(PRAYER_QUESTION);
    // It names exactly one live app — صديق المسلم, the prayer/Quran
    // app — so the assistant can answer it by recommending that app
    // from its live README, not by guessing.
    const liveNames = APPS_CATALOG.map((a) => a.name);
    const namedCount = (s: string) =>
      liveNames.filter((n) => s.includes(n)).length;
    expect(namedCount(suggestions[4])).toBe(0); // the question names no app; the ANSWER is صديق المسلم
    expect(APPS_CATALOG.some((a) => a.name === 'صديق المسلم')).toBe(true);
    expect(
      APPS_CATALOG.filter((a) => a.name === 'صديق المسلم')[0].category
    ).toBe('أدوات');
  });

  test('the suggestion buttons render every entry (wiring pin)', () => {
    // The map renders each entry as a button whose text IS the entry
    // and whose click sends it — so the extracted list above is the
    // rendered list once the window opens.
    expect(
      CHATBOT_SOURCE.includes('{QUICK_SUGGESTIONS.map((suggestion) => (')
    ).toBe(true);
    expect(
      CHATBOT_SOURCE.includes('onClick={() => void handleSend(suggestion)}')
    ).toBe(true);
    expect(CHATBOT_SOURCE.includes('{suggestion}')).toBe(true);
    expect(
      CHATBOT_SOURCE.includes(
        'const showQuickSuggestions = messages.length <= 1 && !isSending;'
      )
    ).toBe(true);
    expect(CHATBOT_SOURCE.includes('{showQuickSuggestions && (')).toBe(true);
  });

  test('the closed window renders the launcher, not the suggestions', () => {
    // SSR renders the closed state (no DOM, no click can open it), so
    // this pins the gate honestly: the FAB is the entry point, and no
    // suggestion text leaks into the closed markup.
    const releases: ReleasesMap = {};
    const readmes: ReadmesMap = {};
    const html = renderToStaticMarkup(
      createElement(GeminiChatbot, { releases, readmes, route: '/' })
    );
    expect(html.includes('اسأل المساعد')).toBe(true);
    for (const s of [...FIRST_THREE, REPLACEMENT_QUESTION, PRAYER_QUESTION]) {
      expect(html.includes(s)).toBe(false);
    }
    expect(html.includes(FORBIDDEN_QUESTION)).toBe(false);
  });
});

describe('267 — the replacement is genuinely answerable', () => {
  test('both named apps are live, none retired', () => {
    const suggestions = extractSuggestions(CHATBOT_SOURCE);
    for (const name of ['AW', 'مشخّص الكراش']) {
      expect(suggestions[3].includes(name)).toBe(true);
      expect(APPS_CATALOG.some((a) => a.name === name)).toBe(true);
    }
    // No retired name anywhere in the 4th suggestion — and the stale
    // backlog example (مساعد المسلم vs صديق المسلم) is rejected, not used.
    for (const name of RETIRED_NAMES) {
      expect(suggestions[3].includes(name)).toBe(false);
    }
    expect(suggestions[3].includes('مساعد المسلم')).toBe(false);
    expect(suggestions[3].includes('صديق المسلم')).toBe(false);
  });

  test('the assistant receives both apps’ README descriptions + features', () => {
    // The two synthetic rows carry DISTINCT descriptions/features, so a
    // difference between the apps CAN be stated from the attached data.
    const items = [
      ctxItem({}),
      ctxItem({
        repo: 'crash-diagnoser',
        name: 'مشخّص الكراش',
        githubUrl: 'https://github.com/Ali-awwww/crash-diagnoser',
        readmeUrl: 'https://github.com/Ali-awwww/crash-diagnoser#readme',
        readmeDescription:
          'يراقب أعطال التطبيقات على الهاتف ويشرحها بالعربية',
        readmeFeatures: [
          'مراقبة الأعطال فور وقوعها',
          'تشخيص مبسّط بالعربية',
        ],
        apkUrl: 'https://example.invalid/crash-diagnoser.apk',
      }),
    ];
    const snapshot = buildSnapshot([], Date.now(), 'empty', true, false);
    const rows = JSON.parse(formatAppsContextJson(items, snapshot)) as Array<
      Record<string, unknown>
    >;
    expect(rows.length).toBe(2);
    expect(rows[0]['الوصف من README']).toBe(
      'مشغل وسائط للفيديو والموسيقى على أندرويد'
    );
    expect(rows[1]['الوصف من README']).toBe(
      'يراقب أعطال التطبيقات على الهاتف ويشرحها بالعربية'
    );
    expect(rows[0]['الوصف من README']).not.toBe(rows[1]['الوصف من README']);
    expect(rows[0]['المزايا من README']).toEqual([
      'تشغيل الفيديو والصوت',
      'تشغيل صوتي في الخلفية',
    ]);
    expect(rows[1]['المزايا من README']).toEqual([
      'مراقبة الأعطال فور وقوعها',
      'تشخيص مبسّط بالعربية',
    ]);
  });

  test('the data table carries no pricing field at all', () => {
    // Why the OLD question was unanswerable: there is no price/free
    // field for the model to quote — pricing is not in the data.
    const items = [ctxItem({})];
    const snapshot = buildSnapshot([], Date.now(), 'empty', true, false);
    const table = formatAppsContextJson(items, snapshot);
    for (const word of ['مجاني', 'مدفوع', 'سعر', 'price']) {
      expect(table.includes(word)).toBe(false);
    }
  });

  test('the system instruction allows README-grounded answers and names pricing as a «لا أعرف» case', () => {
    const items = [ctxItem({})];
    const snapshot = buildSnapshot([], Date.now(), 'empty', true, false);
    const instruction = buildSystemInstruction(items, snapshot);
    // Allowed tasks 1–2 cover a README-grounded comparison.
    expect(
      instruction.includes('ترشيح التطبيق المناسب حسب حاجة الزائر')
    ).toBe(true);
    expect(instruction.includes('شرح وصف التطبيق ومزاياه')).toBe(true);
    // The «لا أعرف» rule names the OLD question's topic explicitly —
    // pricing is a refused case, a README comparison is not.
    expect(instruction.includes('هل التطبيقات مجانية أم مدفوعة؟')).toBe(true);
    expect(
      instruction.includes(
        'لا أعرف، لا توجد معلومات عن ذلك في بيانات المنصة ومستودعات GitHub الحالية'
      )
    ).toBe(true);
    // And the rule lives in chat.ts:427, not in the chatbot component.
    expect(CHAT_SOURCE.includes('هل التطبيقات مجانية أم مدفوعة؟')).toBe(true);
  });
});
