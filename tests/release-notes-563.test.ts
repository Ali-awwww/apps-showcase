// Cycle 38, item 563 (LOW) — the two dead Sadiq-note patterns are
// deleted: SADIQ_NOTE_PATTERNS + its branch in
// dropRepeatedFromPreviousVersion (src/components/ReleaseNotes.tsx).
// Their app retired in cycle 15 and getVisibleBlocks only ever sees
// the seven live apps' bodies (src/data/apps.ts: phone-agent,
// abu-jrin-market, -Vibe-coding, -AW, crash-diagnoser, family-games, al-rafeeq), so the branch
// could never fire on live input — dead weight + a comment that
// documented the cycle-14 decision as if live. The cycle-37 probe
// (review/qa37/probe37-live-bodies.ts) tested both patterns on every
// line of every live body (46 unique bodies), raw and after
// tashkeel-stripping: zero matches.
//
// Deletion, not frozen fixtures (the cycle-37 precedent for item 554,
// which chose delete over document-as-frozen): the patterns are
// app-specific literal strings, not mechanism coverage; freezing them
// would keep asserting behaviour no live input can reach, and the
// mechanism itself (dropRepeatedFromPreviousVersion — general rule +
// keep-marks) stays covered on live Sibaq / MA fixtures, here and in
// the reworked cycle-13 / cycle-14 describes in
// tests/release-notes.test.ts.
//
// Written RED-first: the first two tests FAIL on the cycle-37 base
// (the branch still drops the notes there) and pass only after the
// deletion. The guard tests pass on both — they pin what must NOT
// change: the general mechanism still drops live preservation
// repeats (including across a skipped intermediate version) and
// still keeps live repeated non-preservation bullets.
import {
  dropRepeatedFromPreviousVersion,
  filterDevBlocks,
  firstVisibleBullet,
  parseBlocks,
} from '../src/components/ReleaseNotes';

// The two dead lines, copied verbatim from the deleted cycle-14 479
// fixtures (tests/release-notes.test.ts, before their rework).
const DEAD_NOTE_1 =
  'ملاحظة: دعم Android Auto غير ممكن من تطبيق Capacitor الويب (يحتاج خدمة وسائط أصلية) — لم يُبنَ ولم يُدَّعَ؛ أزرار سماعات البلوتوث تعمل عبر MediaSession.';
const DEAD_NOTE_2 =
  'ملاحظة: أزرار شاشة القفل تعمل ما دام التطبيق يعمل في الخلفية فقط — لا توجد خدمة أمامية (foreground service) تُبقي الصوت بعد إغلاق عملية التطبيق.';

// Live Sibaq preservation fixtures (the same wording the cycle-13
// cross-version tests use): the repeat differs only in the version
// it names, so the general rule drops it.
const SIBAQ_KEEP_V154 =
  'الحفاظ الكامل على كل مميزات v1.5.4، بما فيها بنك الأسئلة (1000 سؤال) وبقاء تسجيل الدخول بـ Google داخل تطبيق أندرويد.';
const SIBAQ_KEEP_V155 =
  'الحفاظ الكامل على كل مميزات v1.5.5، بما فيها بنك الأسئلة (1000 سؤال) وبقاء تسجيل الدخول بـ Google داخل تطبيق أندرويد.';
const SIBAQ_KEEP_V156 =
  'الحفاظ الكامل على كل مميزات v1.5.6، بما فيها بنك الأسئلة (1000 سؤال) وبقاء تسجيل الدخول بـ Google داخل تطبيق أندرويد.';

describe('item 563 — the two dead Sadiq-note patterns are gone', () => {
  test('a repeated dead Sadiq note now stays, even against an earlier body carrying it verbatim', () => {
    const blocks = filterDevBlocks(
      parseBlocks(`- ميزة جديدة\n- ${DEAD_NOTE_1}\n- ${DEAD_NOTE_2}`)
    );
    const out = dropRepeatedFromPreviousVersion(blocks, [
      '- ميزة قديمة\n' +
        `- ${DEAD_NOTE_1}\n` +
        `- ${DEAD_NOTE_2}`,
    ]);
    expect(out).toEqual(blocks);
  });

  test('firstVisibleBullet now returns a leading dead note instead of skipping it', () => {
    expect(
      firstVisibleBullet(`- ${DEAD_NOTE_1}\n- ميزة جديدة`, [
        `- ميزة قديمة\n- ${DEAD_NOTE_1}`,
      ])
    ).toBe(DEAD_NOTE_1);
  });

  test('guard: the live Sibaq preservation repeat still drops, including across a skipped intermediate version', () => {
    const blocks = filterDevBlocks(
      parseBlocks(`- ${SIBAQ_KEEP_V156}\n- ميزة جديدة`)
    );
    const out = dropRepeatedFromPreviousVersion(blocks, [
      '- نص مختلف تماماً',
      `- ${SIBAQ_KEEP_V154}`,
    ]);
    expect(out).toEqual([{ kind: 'list', items: ['ميزة جديدة'] }]);
  });

  test('guard: a live preservation first occurrence still stays', () => {
    const blocks = filterDevBlocks(parseBlocks(`- ${SIBAQ_KEEP_V155}`));
    expect(
      dropRepeatedFromPreviousVersion(blocks, ['- إصدار أقدم بلا هذه الجملة'])
    ).toEqual(blocks);
  });

  test('guard: a repeated live non-preservation bullet still stays', () => {
    const compat =
      'توافق تلقائي: يتم تثبيت التحديث وتطبيقه تلقائياً داخل التطبيق لجميع المعماريات (ARM64 / ARMv7 / x86_64).';
    const blocks = filterDevBlocks(parseBlocks(`- ${compat}`));
    expect(
      dropRepeatedFromPreviousVersion(blocks, [
        `- ${compat}`,
        `- ${compat}`,
        `- ${compat}`,
      ])
    ).toEqual(blocks);
  });
});
