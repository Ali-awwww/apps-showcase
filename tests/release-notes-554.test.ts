// Cycle 37, item 554 (LOW) — the eight dead standing-boilerplate
// patterns are deleted: seven Sadiq-template patterns + the Sibaq
// question-bank line in STANDING_BOILERPLATE_PATTERNS
// (src/components/ReleaseNotes.tsx). Their apps retired in cycle 15
// and getVisibleBlocks only ever sees the seven live apps' bodies
// (src/data/apps.ts: phone-agent, abu-jrin-market, -Vibe-coding,
// -AW, crash-diagnoser, family-games, al-rafeeq), so the patterns could never match live
// input again — dead weight + misleading documentation.
//
// Deletion, not frozen fixtures (the item's other option): the
// patterns are app-specific literal strings, not mechanism coverage;
// freezing them would keep asserting behaviour no live input can
// reach, and the mechanism itself (isStandingBoilerplate /
// extractStandingInfo / filterDevBlocks) stays covered on live
// phone-agent fixtures. Caveat, recorded here and in BUILD-37: the
// fingerprint pattern was the most general-shaped of the eight —
// if any live workflow ever emits the same line verbatim, re-add
// that one pattern (and only that one).
//
// Written RED-first: every assertion in the first three tests fails
// on the cycle-36 base (the patterns still match there) and passes
// only after the deletion. The guard tests pass on both — they pin
// what must NOT change: the live phone-agent standing lines still
// drop / still extract, and a non-template fingerprint wording
// still stays.
import {
  extractStandingInfo,
  filterDevBlocks,
  isStandingBoilerplate,
  parseBlocks,
} from '../src/components/ReleaseNotes';

// The eight dead lines, copied verbatim from the cycle-36
// STANDING_BOILERPLATE_PATTERNS fixtures (tests/release-notes.test.ts
// cycle-12 466 test + cycle-12 468 test, before their deletion).
const DEAD_LINES = [
  'مصحف متكامل على الويب: قراءة بالرسم العثماني، تلاوة القراء، تفسير، حفظ، وتتبع الختمة.',
  'فحص التحديث داخل التطبيق: بطاقة عند فتح التطبيق عند وجود تحديث جديد مع زرّي «تحديث» و«لا تذكرني اليوم»، وقسم «التحديثات» في الإعدادات يعرض الإصدار الحالي ويتيح التحقق اليدوي من وجود تحديث.',
  'تمييز أصفر شفاف للآية الحالية مباشرة على صفحة المصحف يواكب الصوت وانتقال الصفحات.',
  'قائمة خيارات شبكية مدمجة ومنظمة لشاشات الهواتف.',
  'تذكيرات محلية بإشعارات أندرويد.',
  'مخطط الرابط المخصص: sadiqalmuslim (يفتح التطبيق من زر «افتح التطبيق» في المعرض).',
  'بصمة SHA-256 للشهادة: 04:A8:D1:6F:F7:6C:60:26:4F:DA:79:9D:22:3F:7B:57:96:3A:8D:85:06:71:26:1C:D8:C4:97:02:EB:34:B8:59',
  'بنك الأسئلة ما زال 1000 سؤال فريد (35 سؤالاً أساسياً + 965 سؤالاً موسعاً، إضافة إلى 20 سؤال حفظ)، بلا إضافة أو حذف لأي سؤال.',
];

describe('item 554 — the eight dead Sadiq/Sibaq boilerplate patterns are gone', () => {
  test('none of the eight dead lines is standing boilerplate any more', () => {
    expect(DEAD_LINES).toHaveLength(8);
    for (const line of DEAD_LINES) {
      expect(isStandingBoilerplate(line)).toBe(false);
    }
  });

  test('a body made only of the eight dead lines is kept whole (no longer filtered)', () => {
    const body = DEAD_LINES.map((line) => `- ${line}`).join('\n');
    const kept = filterDevBlocks(parseBlocks(body)).flatMap((b) =>
      b.kind === 'list' ? b.items : []
    );
    expect(kept).toEqual(DEAD_LINES);
  });

  test('extractStandingInfo finds nothing in a Sadiq-template-only body', () => {
    const body = DEAD_LINES.slice(0, 7)
      .map((line) => `- ${line}`)
      .join('\n');
    expect(extractStandingInfo(body)).toEqual([]);
  });

  test('guard: the live phone-agent standing lines still drop and still extract', () => {
    const body = [
      'ملاحظة عن الأذونات: مكتبة WorkManager 2.12.0 تدمج إذنَي FOREGROUND_SERVICE و WAKE_LOCK (عاديان، بلا طلب من المستخدم) في الـ APK المدمج؛ التطبيق نفسه لا يستدعي setForeground ولا يمسك WakeLock.',
      '',
      'للتثبيت: حمّل app-release.apk وثبّته فوق النسخة الحالية دون حذفها — لا تحذف التطبيق أولاً، حتى تبقى محادثاتك ومهامك.',
      '',
      'البصمة:',
      '',
      '- SHA-1: سيطبعها سجل البناء (apksigner)',
      '- SHA-256: سيطبعها سجل البناء (apksigner)',
      '',
      '- إصلاح حقيقي للمستخدم.',
    ].join('\n');
    const kept = filterDevBlocks(parseBlocks(body)).flatMap((b) =>
      b.kind === 'list' ? b.items : b.kind === 'paragraph' ? [b.text] : []
    );
    expect(kept).toEqual(['إصلاح حقيقي للمستخدم.']);
    expect(extractStandingInfo(body)).toEqual([
      'ملاحظة عن الأذونات: مكتبة WorkManager 2.12.0 تدمج إذنَي FOREGROUND_SERVICE و WAKE_LOCK (عاديان، بلا طلب من المستخدم) في الـ APK المدمج؛ التطبيق نفسه لا يستدعي setForeground ولا يمسك WakeLock.',
      'للتثبيت: حمّل app-release.apk وثبّته فوق النسخة الحالية دون حذفها — لا تحذف التطبيق أولاً، حتى تبقى محادثاتك ومهامك.',
      'البصمة:',
      'SHA-1: سيطبعها سجل البناء (apksigner)',
      'SHA-256: سيطبعها سجل البناء (apksigner)',
    ]);
  });

  test('guard: a non-template fingerprint wording still stays (never matched any pattern)', () => {
    expect(
      isStandingBoilerplate('بصمة SHA-256 للشهادة: تحقق الآن من داخل التطبيق')
    ).toBe(false);
    expect(
      filterDevBlocks(
        parseBlocks(
          '- بصمة SHA-256 للشهادة: تحقق الآن من داخل التطبيق'
        )
      ).length
    ).toBe(1);
  });
});
