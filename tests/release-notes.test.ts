// Cycle 7 — «ما الجديد» truncates full changelogs to 3 bullets
// (backlog 263). Tests the pure truncation; the toggle itself is a
// one-line state flip in the component.
import { readFileSync } from 'node:fs';
import {
  COMPACT_BULLET_LIMIT,
  dropOlderVersionSections,
  dropRepeatedFromPreviousVersion,
  extractStandingInfo,
  filterDevBlocks,
  firstVisibleBullet,
  hasUserPossessiveThing,
  isDevFacingText,
  isEnglishDevText,
  parseBlocks,
  stripMachinePreamble,
  stripTashkeel,
  truncateCompactBlocks,
  type NoteBlock,
} from '../src/components/ReleaseNotes';

describe('truncateCompactBlocks', () => {
  test('the limit is 3 bullets', () => {
    expect(COMPACT_BULLET_LIMIT).toBe(3);
  });

  test('five bullets across two lists → first 3 visible, 2 hidden', () => {
    const blocks: NoteBlock[] = [
      { kind: 'heading', text: 'ما الجديد' },
      { kind: 'list', items: ['أ', 'ب', 'ج'] },
      { kind: 'list', items: ['د', 'هـ'] },
    ];
    const result = truncateCompactBlocks(blocks);
    expect(result.totalBullets).toBe(5);
    expect(result.hiddenBullets).toBe(2);
    expect(result.visible).toEqual([
      { kind: 'heading', text: 'ما الجديد' },
      { kind: 'list', items: ['أ', 'ب', 'ج'] },
    ]);
  });

  test('three or fewer bullets → nothing hidden', () => {
    const blocks: NoteBlock[] = [
      { kind: 'list', items: ['أ', 'ب'] },
      { kind: 'paragraph', text: 'ملاحظة قصيرة' },
    ];
    const result = truncateCompactBlocks(blocks);
    expect(result.hiddenBullets).toBe(0);
    expect(result.visible).toEqual(blocks);
  });

  test('headings and paragraphs survive truncation untouched', () => {
    const blocks: NoteBlock[] = [
      { kind: 'paragraph', text: 'مقدمة' },
      { kind: 'list', items: ['أ', 'ب', 'ج', 'د'] },
      { kind: 'heading', text: 'التفاصيل' },
      { kind: 'paragraph', text: 'خاتمة' },
    ];
    const result = truncateCompactBlocks(blocks);
    expect(result.hiddenBullets).toBe(1);
    expect(result.visible).toEqual([
      { kind: 'paragraph', text: 'مقدمة' },
      { kind: 'list', items: ['أ', 'ب', 'ج'] },
      { kind: 'heading', text: 'التفاصيل' },
      { kind: 'paragraph', text: 'خاتمة' },
    ]);
  });

  test('no lists → unchanged', () => {
    const blocks: NoteBlock[] = [
      { kind: 'paragraph', text: 'نص بلا نقاط' },
    ];
    const result = truncateCompactBlocks(blocks);
    expect(result.totalBullets).toBe(0);
    expect(result.hiddenBullets).toBe(0);
    expect(result.visible).toEqual(blocks);
  });
});

describe('filterDevBlocks (cycle 8, (ح4) 331 — backlog 319)', () => {
  test('a dev bullet is dropped, user bullets survive', () => {
    const blocks: NoteBlock[] = [
      { kind: 'paragraph', text: 'تحديث سباق المعلومات إلى v1.5.15:' },
      {
        kind: 'list',
        items: [
          'إصلاح عيب الشريط السفلي',
          'قبل النشر نفّذ ترحيلات قاعدة البيانات الأربعة supabase/migration-v1515-async-claim-expiry.sql من SQL Editor',
          'بنك الأسئلة ما زال 1000 سؤال',
        ],
      },
    ];
    const filtered = filterDevBlocks(blocks);
    expect(filtered).toEqual([
      { kind: 'paragraph', text: 'تحديث سباق المعلومات إلى v1.5.15:' },
      {
        kind: 'list',
        items: ['إصلاح عيب الشريط السفلي', 'بنك الأسئلة ما زال 1000 سؤال'],
      },
    ]);
  });

  test('a dev paragraph is dropped even though truncation never touches paragraphs', () => {
    const blocks: NoteBlock[] = [
      { kind: 'paragraph', text: 'إصلاحات عامة في هذا الإصدار.' },
      {
        kind: 'paragraph',
        text: 'ملاحظة: شغّل migration-v1515.sql من SQL Editor قبل النشر.',
      },
    ];
    expect(filterDevBlocks(blocks)).toEqual([
      { kind: 'paragraph', text: 'إصلاحات عامة في هذا الإصدار.' },
    ]);
  });

  test('a «للمطوّرين» heading drops its whole section', () => {
    const blocks: NoteBlock[] = [
      { kind: 'heading', text: 'ما الجديد' },
      { kind: 'list', items: ['ميزة جديدة للمستخدم'] },
      { kind: 'heading', text: 'للمطوّرين' },
      { kind: 'paragraph', text: 'خطوات النشر والترحيل.' },
      { kind: 'list', items: ['نفّذ السكربت ثم أعد التشغيل'] },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'شكراً لكم.' },
    ];
    expect(filterDevBlocks(blocks)).toEqual([
      { kind: 'heading', text: 'ما الجديد' },
      { kind: 'list', items: ['ميزة جديدة للمستخدم'] },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'شكراً لكم.' },
    ]);
  });

  test('a list left empty by the filter is dropped, not rendered empty', () => {
    const blocks: NoteBlock[] = [
      { kind: 'paragraph', text: 'مقدمة' },
      { kind: 'list', items: ['نفّذ migration-v1.sql من SQL Editor'] },
    ];
    expect(filterDevBlocks(blocks)).toEqual([
      { kind: 'paragraph', text: 'مقدمة' },
    ]);
  });

  test('isDevFacingText matches dev vocabulary, not ordinary words', () => {
    expect(isDevFacingText('نفّذ ترحيلات قاعدة البيانات')).toBe(true);
    expect(isDevFacingText('run the migration from SQL Editor')).toBe(true);
    expect(isDevFacingText('supabase/migration-v1515-async.sql')).toBe(true);
    expect(isDevFacingText('إصلاح عيب الشريط السفلي')).toBe(false);
    expect(isDevFacingText('بنك الأسئلة ما زال 1000 سؤال')).toBe(false);
    // Fix round, B1: bare «ترحيل» alone is NOT dev-facing. AW Player
    // v1.0.9 promises the user «…يأتي مع ترحيل يحفظ مكتبتك…» — a
    // user-facing guarantee the old bare /ترحيل/i dropped.
    expect(
      isDevFacingText(
        'سياسة واضحة لقاعدة بيانات المكتبة: أي تغيير فيها مستقبلاً يأتي مع ترحيل يحفظ مكتبتك، ولا حذف تلقائي لها أبداً'
      )
    ).toBe(false);
    expect(
      isDevFacingText('ترحيل بياناتك القديمة إلى الإصدار الجديد يتم تلقائياً')
    ).toBe(false);
    // …but «ترحيل» next to a dev-instruction marker still is.
    expect(isDevFacingText('شغّل ترحيلات supabase قبل النشر')).toBe(true);
    expect(isDevFacingText('طبّق ترحيل قاعدة البيانات')).toBe(true);
    expect(isDevFacingText('نفذ ترحيلات قاعدة البيانات')).toBe(true);
  });

  test('a singular «للمطوّر» heading drops its section (fix round, QA D1)', () => {
    // The old pattern ended the singular forms with `\b`, which is
    // dead after Arabic letters in JS — a singular heading never
    // opened a dev section. The plural heading must still drop, and
    // a normal user heading must still survive.
    const blocks: NoteBlock[] = [
      { kind: 'heading', text: 'ما الجديد' },
      { kind: 'list', items: ['ميزة جديدة للمستخدم'] },
      { kind: 'heading', text: 'ملاحظات للمطوّر' },
      { kind: 'paragraph', text: 'خطوة نشر بلا أي كلمة مفتاحية.' },
      { kind: 'list', items: ['أعد التشغيل بعد التحديث'] },
      { kind: 'heading', text: 'للمطور' },
      { kind: 'paragraph', text: 'خطوة ثانية بلا كلمة مفتاحية.' },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'شكراً لكم.' },
    ];
    expect(filterDevBlocks(blocks)).toEqual([
      { kind: 'heading', text: 'ما الجديد' },
      { kind: 'list', items: ['ميزة جديدة للمستخدم'] },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'شكراً لكم.' },
    ]);
  });

  test('AW Player v1.0.9 live body: the «ترحيل يحفظ مكتبتك» promise survives (fix round, B1)', () => {
    // Verbatim body from the live /api/latest snapshot (2026-12-03,
    // ~/workspace/tmp-parts/fonts6/latest.json): 11 bullets in two
    // sections (v1.0.9 + v1.0.8). The old bare /ترحيل/i dropped the
    // v1.0.8 policy bullet — a user-facing promise, not an
    // instruction. Cycle 12, 460: the v1.0.8 section is an OLDER
    // VERSION section, so the v1.0.9 display keeps only its own 4
    // bullets — the promise bullet is not lost, it belongs to the
    // v1.0.8 row in «إصدارات سابقة», where it still survives the
    // filter on its own (second half below).
    const body = [
      '## جديد في v1.0.9',
      '',
      '- حذف اعتماديات ميتة لا يستخدمها التطبيق (Moshi وRetrofit وFirebase AI وAppCheck وDataStore والتنقّل بـ Compose وأذونات Accompanist ومسجّل OkHttp)، فتصغر حزمة التثبيت — والحجم الدقيق يُقاس من بناء النشر التلقائي بعد النشر فقط.',
      '- تثبيت ملف مخطط قاعدة بيانات المكتبة (Room v1) في المستودع، فيبقى تاريخ المخطط مرئياً وقابلاً للمراجعة عند أي تغيير مستقبلي.',
      '- تشديد فحص ملاحظات الإصدار في النشر: صار يطابق رقم الإصدار كاملاً، فلا يعود v1.0.9 يطابق v1.0.90 خطأً.',
      '- توضيح في توثيق خريطة تصنيف الوسائط أن نطاقها خريطة التصنيف فقط.',
      '',
      '## جديد في v1.0.8',
      '',
      '- إصلاح في النشر: ملاحظات كل إصدار صارت تُقرأ من ملف خاص بها، فلا يعود نص إصدار سابق يظهر مكان نص الإصدار الجديد.',
      '- تحديث أدوات البناء والنشر التلقائي إلى أحدث إصداراتها.',
      '- بقي شكل المكتبة والتشغيل كما هو، مع إصلاح تصنيف بعض صيغ الصوت والفيديو عند الاستيراد والتنزيل.',
      '- روابط مثل box.com وfirefox.com لم تعد تُرفض خطأً كروابط منصة X، وإن رُفض رابط منصة فعلاً ظهر سبب الرفض بدل أن يبدو الزر ميتاً.',
      '- صيغ مثل mov وavi وflv وflac صارت تُصنَّف وتُسجَّل بنوعها الصحيح في كل مكان، لا في بعضه.',
      '- سياسة واضحة لقاعدة بيانات المكتبة: أي تغيير فيها مستقبلاً يأتي مع ترحيل يحفظ مكتبتك، ولا حذف تلقائي لها أبداً.',
      '- وفي حالات نادرة قد يتكرر ملف ممسوح سابقاً إن أعاد النظام فهرسة مكتبته (مثلاً بعد مسح بيانات «Media Storage») فأعطاه معرّفاً جديداً.',
    ].join('\n');
    const blocks = parseBlocks(body);
    expect(blocks.length).toBe(4);
    const filtered = filterDevBlocks(blocks);
    const bullets = filtered
      .filter((b) => b.kind === 'list')
      .flatMap((b) => (b.kind === 'list' ? b.items : []));
    // Cycle 12, 460: only the v1.0.9 section's bullets show for
    // v1.0.9 — the 7 v1.0.8 bullets are that version's own notes.
    // Cycle 13, 471: the «حذف اعتماديات ميتة…» bullet drops too
    // (marker «حذف اعتماد» + token «النشر التلقائي»), so v1.0.9
    // shows 3 bullets, not 4 — the contract itself changed, and
    // the dropped bullet is pinned in the 471 test below.
    // Cycle 14, 477: the «تثبيت ملف مخطط…» bullet drops as well
    // (marker «تثبيت ملف مخطط» + token Room/«المستودع»), so v1.0.9
    // shows 2 bullets — pinned in the 477 test below.
    expect(bullets.length).toBe(2);
    expect(bullets).not.toContain(
      'حذف اعتماديات ميتة لا يستخدمها التطبيق (Moshi وRetrofit وFirebase AI وAppCheck وDataStore والتنقّل بـ Compose وأذونات Accompanist ومسجّل OkHttp)، فتصغر حزمة التثبيت — والحجم الدقيق يُقاس من بناء النشر التلقائي بعد النشر فقط.'
    );
    expect(JSON.stringify(filtered).includes('ترحيل')).toBe(false);
    // ...and the promise still survives when v1.0.8 is displayed as
    // its own release (the carve-out, not the version drop, saves it).
    const v108 = filterDevBlocks(
      parseBlocks(
        [
          '## جديد في v1.0.8',
          '',
          '- سياسة واضحة لقاعدة بيانات المكتبة: أي تغيير فيها مستقبلاً يأتي مع ترحيل يحفظ مكتبتك، ولا حذف تلقائي لها أبداً.',
        ].join('\n')
      )
    );
    const v108Bullets = v108
      .filter((b) => b.kind === 'list')
      .flatMap((b) => (b.kind === 'list' ? b.items : []));
    expect(v108Bullets.length).toBe(1);
    expect(v108Bullets[0].includes('ترحيل يحفظ مكتبتك')).toBe(true);
  });

  test('Sibaq v1.5.15 live body: the SQL bullet is filtered by design, not by truncation luck', () => {
    // Verbatim body from the live /api/latest snapshot (2026-12-03):
    // the SQL instruction is bullet 5 of 6, so cycle-7 truncation hid
    // it in compact mode only by luck — full mode showed it verbatim.
    // The filter must remove it from the parsed blocks themselves, so
    // NEITHER mode can show it, and the remaining 4 bullets are the
    // truncation budget (3 visible + 1 hidden), not 6 — the 6th
    // bullet is the standing question-bank line, dropped by cycle 12
    // item 468 (see below).
    const body = [
      'تحديث سباق المعلومات إلى v1.5.15:',
      '- إصلاح عيب الشريط السفلي الثابت الذي كان يغطي زر «السؤال التالي» على سطح المكتب (1920×998): بطاقة الشرح تُمرَّر إلى العرض عند ظهورها، والشريط السفلي مخفي أثناء شاشة السباق (لها زر خروج خاص).',
      '- المباريات غير المتزامنة: المنشئ الذي لعب جولته يُعرض الآن «لعبتَ — بانتظار انضمام» مع زر «عرض» بدل «العب جولتك»؛ وشاشة المنتهية تعرض نتيجتك (النقاط والإجابات الصحيحة)؛ والعدّاد يعرض الثواني تحت الدقيقة ولا يعرض «NaN دقائق» أبداً.',
      '- زر «🔁 تحدٍّ جديد ضد X» يعيد المباراة فعلاً بنفس الإعدادات مع رابط منسوخ جاهز للمشاركة؛ وقسم «آخر المباريات المنتهية» مطوي افتراضياً مع زر «عرض المزيد» (دفعات من 5 حتى أحدث 20 مباراة).',
      '- إلغاء التحدي: المنشئ يستطيع إلغاء تحدٍّ لم ينضم إليه أحد (علَم إلغاء لا حذف)؛ وعدّاد الجولات المرسلة يُزاد الآن ذرياً عبر دالة قاعدة بيانات؛ وأسئلة المباراة تُحفظ عند إنشائها فلا تتغير إن عُدّل بنك الأسئلة لاحقاً.',
      '- ملاحظة: قبل النشر نفّذ ترحيلات قاعدة البيانات الأربعة supabase/migration-v1515-async-claim-expiry.sql و supabase/migration-v1515-async-bump.sql و supabase/migration-v1515-async-question-ids.sql و supabase/migration-v1515-async-cancel.sql من SQL Editor (بالترتيب، وبعد ترحيلات الإصدارات السابقة إن لم تكن قد طُبِّقت بعد)؛ ثم أعد تشغيل confirm-v1513.sql للتأكد أن حارس المطالبة ما زال أخضر.',
      '- بنك الأسئلة ما زال 1000 سؤال فريد (35 سؤالاً أساسياً + 965 سؤالاً موسعاً، إضافة إلى 20 سؤال حفظ)، بلا إضافة أو حذف لأي سؤال.',
    ].join('\n');
    const blocks = parseBlocks(body);
    expect(blocks.length).toBe(2);
    const filtered = filterDevBlocks(blocks);
    const text = JSON.stringify(filtered);
    expect(text.includes('ترحيل')).toBe(false);
    expect(text.toLowerCase().includes('migration')).toBe(false);
    expect(text.toLowerCase().includes('supabase')).toBe(false);
    expect(text.toLowerCase().includes('sql')).toBe(false);
    // Cycle 12, 468: the last bullet («بنك الأسئلة ما زال 1000 سؤال
    // فريد…») is a standing status line, not a change — it drops too.
    // 4 user bullets remain (the SQL one and the status line are
    // gone, not truncated).
    const bullets = filtered
      .filter((b) => b.kind === 'list')
      .flatMap((b) => (b.kind === 'list' ? b.items : []));
    expect(bullets.length).toBe(4);
    // And compact truncation now budgets over the 4, not 6.
    const truncation = truncateCompactBlocks(filtered);
    expect(truncation.totalBullets).toBe(4);
    expect(truncation.hiddenBullets).toBe(1);
  });

  test('the component filters before truncating, in both modes', () => {
    // Source pin: ReleaseNotes applies filterDevBlocks to the parsed
    // blocks before any truncation, so full mode cannot leak what
    // compact mode hides.
    const source = readFileSync(
      new URL('../src/components/ReleaseNotes.tsx', import.meta.url),
      'utf8'
    );
    expect(source.includes('filterDevBlocks(parseBlocks(trimmed))')).toBe(
      true
    );
  });
});

describe('filterDevBlocks (cycle 9 — backlog 394/395/396/397, D2/D5/D6/D7/D8/N5)', () => {
  test('live false positives restored (RESEARCH-9 §أ-2): user text with a bare token stays', () => {
    // Exact live strings from the 158-release sweep (2026-12-03):
    // the cycle-8 filter dropped all of these — 8 confirmed errors.
    expect(
      isDevFacingText(
        'إصلاح حفظ تسجيل الدخول عبر Supabase والتعامل مع روابط وتوكنز الجلسة وتوجيه Capacitor.'
      )
    ).toBe(false); // Sibaq v1.5.2 — a login fix the user sees
    expect(
      isDevFacingText(
        'أوضاع أونلاين عبر Supabase Realtime: مطابقة عشوائية، غرف أصدقاء برابط/رمز، تحدٍّ يومي، بطولات.'
      )
    ).toBe(false); // Sibaq v1.0–v1.4.1 (6×) — the online modes themselves
    expect(
      isDevFacingText(
        'سباق 10 أسئلة ضد الكمبيوتر (15 ثانية لكل سؤال)، مع قدرات خاصة (تخطّي، تجميد الخصم، مضاعفة النقاط) وسؤال فاصل عند التعادل، وأوضاع أونلاين عبر Supabase Realtime، وتقدّم وألقاب وإنجازات ولوحة صدارة، وزر «شارك النتيجة» كصورة'
      )
    ).toBe(false); // Sibaq v1.4 — the long variant of the same bullet
    expect(
      isDevFacingText(
        'إزالة Supabase نهائياً من التطبيق: المصادقة عبر Firebase Auth (بريد وكلمة مرور + Google + استعادة كلمة المرور + تأكيد البريد)، والبيانات عبر Cloud Firestore.'
      )
    ).toBe(false); // Vibe v1.0.3 — the login method itself changed
    // Borderline (RESEARCH-9 §أ-2, BUILD-9 decision): MA v1.3.7+322 is
    // the release's own summary paragraph, not an instruction — the
    // filter cannot tell a summary from an instruction, and deleting a
    // release's summary is worse than showing technical wording. Kept.
    expect(
      isDevFacingText(
        'إصلاح العيوب التقنية في قبس (المراحل 1–3): أمان Supabase، بناء وهوية «مساعد المسلم»، وتجريد Gemini تمهيداً للنقل من Firebase'
      )
    ).toBe(false);
  });

  test('live dev instructions still drop (RESEARCH-9 §أ-2 — the 5 correct drops)', () => {
    expect(
      isDevFacingText(
        'ملاحظة: قبل النشر نفّذ ترحيلات قاعدة البيانات الأربعة supabase/migration-v1515-async-claim-expiry.sql و supabase/migration-v1515-async-bump.sql من SQL Editor (بالترتيب، وبعد ترحيلات الإصدارات السابقة إن لم تكن قد طُبِّقت بعد)'
      )
    ).toBe(true); // Sibaq v1.5.15
    expect(
      isDevFacingText(
        'ملاحظة: قبل النشر نفّذ ترحيل قاعدة البيانات supabase/migration-v1512-async-matches.sql من SQL Editor (أعمدة المهلة والإجابات + قيد الجولة الواحدة + سياسات RLS).'
      )
    ).toBe(true); // Sibaq v1.5.12
    expect(
      isDevFacingText(
        'v1.0.9: ship unpublished main fixes + remove deprecated AI SDK + harden secrets/migration by @Ali-awwww in https://github.com/Ali-awwww/-Vibe-coding/pull/5'
      )
    ).toBe(true); // Vibe v1.0.9 — generated «What's Changed» PR line
    expect(
      isDevFacingText(
        'v1.5.4 — إصلاح سطر مفتاح Supabase المشوّه ونقل VITE_* إلى أسرار GitHub'
      )
    ).toBe(true); // Market v1.5.4 — key/secrets fix
    expect(
      isDevFacingText('feat: unify Muslim Assistant design and harden Supabase')
    ).toBe(true); // MA v1.3.7+313 — raw commit message
  });

  test('live latest leaks now drop (RESEARCH-9 §أ-1 — Sibaq 17/16 + Vibe 12)', () => {
    expect(
      isDevFacingText(
        'ملاحظة: قبل النشر طُبِّقت ترحيلات قاعدة البيانات الخاصة بهذا الإصدار (حد إنشاء الغرف، حارس مدة النتائج، ونظام Elo).'
      )
    ).toBe(true); // Sibaq v1.5.17 — passive «طُبِّقت» (D8)
    expect(
      isDevFacingText(
        'ملاحظة: قبل النشر طُبِّق ترحيل قاعدة البيانات الخاص بهذا الإصدار (حارس المطالبة يشمل الآن أسئلة المباراة المحفوظة).'
      )
    ).toBe(true); // Sibaq v1.5.16 — passive «طُبِّق» (D8)
    expect(
      isDevFacingText(
        'ترحيل قاعدة البيانات 22←23: عمود جديد `firstAidStepsTried` في سجل الأعطال لحفظ خطوات الإسعافات المجرّبة.'
      )
    ).toBe(true); // Vibe v1.0.12 — bare «ترحيل قاعدة البيانات» (N5)
    expect(
      isDevFacingText(
        'اختبارات جديدة لترحيل 22←23 ولحارس `Bearer` في GitHub ولتعديل مفتاح المزود (المستودع + ViewModel) ولفحص التحديث الصادق.'
      )
    ).toBe(true); // Vibe v1.0.12 — numbered schema migration (N5)
  });

  test('D8: tashkeel is stripped before matching, on both sides', () => {
    expect(stripTashkeel('طُبِّقت')).toBe('طبقت');
    expect(stripTashkeel('نَفِّذْ')).toBe('نفذ');
    expect(stripTashkeel('تَرْحِيل')).toBe('ترحيل');
    // Fully-vowelled dev instruction drops; fully-vowelled user
    // promise stays — the old literal patterns missed both.
    expect(isDevFacingText('نَفِّذْ تَرْحِيل قاعدة البيانات')).toBe(true);
    expect(isDevFacingText('تَرْحِيل يحفظ مكتبتك')).toBe(false);
    // Existing expectations use «نفّذ» WITH shadda — normalization
    // must handle both sides, not just the vowelled input.
    expect(isDevFacingText('نفّذ ترحيلات قاعدة البيانات')).toBe(true);
  });

  test('N5: widened markers catch «قم» / «رحِّل» / «انقل» — with boundaries', () => {
    expect(isDevFacingText('قم بترحيل قاعدة البيانات قبل النشر')).toBe(true);
    expect(isDevFacingText('رحِّل قاعدة البيانات إلى الإصدار الجديد')).toBe(true);
    expect(isDevFacingText('انقل ترحيلات قاعدة البيانات قبل النشر')).toBe(true);
    // Boundaries: «ترحيل بياناتك القديمة يتم تلقائياً» stays (no
    // marker), and «ترحيل قاعدة بياناتك» stays — the phrase needs
    // the «ال» («قاعدة البيانات», not «قاعدة بياناتك»).
    expect(
      isDevFacingText('ترحيل بياناتك القديمة إلى الإصدار الجديد يتم تلقائياً')
    ).toBe(false);
    expect(isDevFacingText('ترحيل قاعدة بياناتك يتم تلقائياً')).toBe(false);
    expect(isDevFacingText('حدّثنا قاعدة البيانات')).toBe(false);
    expect(isDevFacingText('إصلاح في قاعدة البيانات')).toBe(false);
  });

  test('D2/D5: bare migration/supabase/.sql/sql tokens no longer drop user text', () => {
    expect(
      isDevFacingText('أضفنا شرحاً مبسطاً عن قواعد البيانات ولغة SQL للمبتدئين')
    ).toBe(false);
    expect(isDevFacingText('شرح عن SQL للمبتدئين')).toBe(false);
    expect(isDevFacingText('تعلّم أساسيات migration في هذا الدرس')).toBe(false);
    expect(isDevFacingText('نقلنا بياناتك عبر supabase بأمان')).toBe(false);
    expect(isDevFacingText('ملف الإعدادات database.sql جاهز')).toBe(false);
    expect(isDevFacingText('افتح ملف config.sql لتعديل الإعدادات')).toBe(false);
    // …but the same tokens WITH a marker still drop.
    expect(isDevFacingText('ترحيل migration-v2.sql')).toBe(true);
    expect(isDevFacingText('supabase/migration-v1515-async.sql')).toBe(true);
    expect(isDevFacingText('run the migration from SQL Editor')).toBe(true);
    expect(isDevFacingText('شغّل migration-v1515.sql من SQL Editor')).toBe(true);
  });

  test('D6: a «المطوّر» heading without the «لِـ» prefix drops its section', () => {
    const withHeading = (heading: string): NoteBlock[] => [
      { kind: 'heading', text: 'ما الجديد' },
      { kind: 'list', items: ['ميزة جديدة للمستخدم'] },
      { kind: 'heading', text: heading },
      { kind: 'paragraph', text: 'خطوة نشر بلا أي كلمة مفتاحية.' },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'شكراً لكم.' },
    ];
    const kept = [
      { kind: 'heading', text: 'ما الجديد' },
      { kind: 'list', items: ['ميزة جديدة للمستخدم'] },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'شكراً لكم.' },
    ];
    expect(filterDevBlocks(withHeading('ملاحظات المطوّر'))).toEqual(kept);
    expect(filterDevBlocks(withHeading('دليل المطور'))).toEqual(kept);
    expect(filterDevBlocks(withHeading('ملاحظات المطوّرين'))).toEqual(kept);
    // …but a user heading that merely mentions a developer stays.
    const userHeading = withHeading('مطوّر التطبيق يرحب بكم');
    expect(JSON.stringify(filterDevBlocks(userHeading))).toContain(
      'خطوة نشر بلا أي كلمة مفتاحية.'
    );
    expect(
      JSON.stringify(
        filterDevBlocks(withHeading('تطوير التطبيق مستمر'))
      )
    ).toContain('خطوة نشر بلا أي كلمة مفتاحية.');
  });

  test('D7: an indented continuation joins its bullet, then the filter sees the whole instruction', () => {
    expect(parseBlocks('- نفّذ\n  ترحيلات قاعدة البيانات')).toEqual([
      { kind: 'list', items: ['نفّذ ترحيلات قاعدة البيانات'] },
    ]);
    expect(
      filterDevBlocks(parseBlocks('- نفّذ\n  ترحيلات قاعدة البيانات'))
    ).toEqual([]);
    // A user continuation stays as ONE kept item, not two blocks.
    expect(parseBlocks('- أصلحنا الخطأ\n  في الشاشة الرئيسية')).toEqual([
      { kind: 'list', items: ['أصلحنا الخطأ في الشاشة الرئيسية'] },
    ]);
    expect(
      filterDevBlocks(parseBlocks('- أصلحنا الخطأ\n  في الشاشة الرئيسية'))
    ).toEqual([
      { kind: 'list', items: ['أصلحنا الخطأ في الشاشة الرئيسية'] },
    ]);
    // A blank line breaks the join; a sub-bullet stays its own bullet.
    expect(
      parseBlocks('- نفّذ\n\n  ترحيلات قاعدة البيانات')
    ).toEqual([
      { kind: 'list', items: ['نفّذ'] },
      { kind: 'paragraph', text: 'ترحيلات قاعدة البيانات' },
    ]);
    expect(parseBlocks('- ميزة أولى\n  - نقطة فرعية\n- ميزة ثانية')).toEqual([
      {
        kind: 'list',
        items: ['ميزة أولى', 'نقطة فرعية', 'ميزة ثانية'],
      },
    ]);
  });
});

describe('filterDevBlocks / parseBlocks (cycle 10 — O1/O2/O3/R1/R2/R3/R10/R11)', () => {
  test('N1 (cycle 11 fix round): «قم» past forms are a marker ONLY next to ترحيل/migration — QA-11 F1/F2', () => {
    // Fix round (QA-11 §1.4): the first build let «قم» past forms
    // drop next to ANY token, which broke the filter both ways —
    // «قمنا بـ» is narrative past (the standard Arabic changelog
    // voice), not an imperative, and the «قم» stem missed the 3rd
    // person «قام» paradigm. The marker test is split now.
    // (1) The N1 target still drops: «قم» past + ترحيل.
    expect(isDevFacingText('قمت بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قمت بترحيل قاعدة البيانات')).toBe(true);
    expect(isDevFacingText('قمنا بترحيل قاعدة البيانات')).toBe(true);
    expect(isDevFacingText('قمتم بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قمتن بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قمتما بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قموا بترحيل الملفات')).toBe(true);
    // Diacritics and mixed Arabic/English still drop (no carve-out:
    // «files» is not a user-thing noun).
    expect(isDevFacingText('قُمتُ بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قمت بترحيل files من هاتفك')).toBe(true);
    // (2) The «قام» paradigm drops too (F2): 3rd-person past uses
    // the «قام» stem, not «قم» + suffix.
    expect(isDevFacingText('قام بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قامت بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قاموا بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قاما بترحيل الملفات')).toBe(true);
    // (3) Bare imperative «قم» is still a general marker (cycle 9):
    // «قم بترحيل الملفات» drops; the marker-alone rule is unchanged.
    expect(isDevFacingText('قم بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قم بنقل الملفات')).toBe(false);
    expect(isDevFacingText('قمت بحفظ نسختك')).toBe(false);
    expect(isDevFacingText('قمنا بتحديث التطبيق')).toBe(false);
    // (4) «قم» past + Supabase / «قاعدة البيانات» is narration and
    // stays (F1): the Supabase feature-name protection (cycle 9) and
    // the DB-narrative protection (cycle 10) are restored.
    expect(
      isDevFacingText('قمنا بإضافة أوضاع أونلاين عبر Supabase Realtime')
    ).toBe(false);
    expect(isDevFacingText('قمنا بتحسين المزامنة عبر Supabase')).toBe(false);
    expect(isDevFacingText('قمنا بإزالة Supabase نهائياً')).toBe(false);
    expect(isDevFacingText('قمت بإصلاح مشكلة في Supabase')).toBe(false);
    expect(isDevFacingText('قمنا بتحديث قاعدة البيانات')).toBe(false);
    expect(isDevFacingText('قمنا بإصلاح قاعدة البيانات')).toBe(false);
    expect(isDevFacingText('قمنا بتحسين قاعدة البيانات')).toBe(false);
    // «رحل» past forms are unchanged — a general marker, because
    // «رحل» MEANS migration: «رحلت قاعدة البيانات» still drops.
    expect(isDevFacingText('رحلت قاعدة البيانات')).toBe(true);
    expect(isDevFacingText('رحلنا قاعدة البيانات')).toBe(true);
    // Cycle 13, 6c: the dual «-تا» joins both groups (QA-11 §7
    // leftover) — «قمتا/قامتا بترحيل…» and «رحلتا…» drop now, like
    // the singular.
    expect(isDevFacingText('قمتا بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('رحلتا قاعدة البيانات')).toBe(true);
  });

  test('N1 fix round: the O3 user-count / user-thing carve-out runs before the marker test', () => {
    // A user-count / user-thing migration NEVER drops, whatever the
    // marker — the whole «قمنا بترحيل <user thing>» class, with and
    // without numbers (QA-11 F1, §1.2a). The first build documented
    // «قمنا بترحيل 22 صورة…» as a trade-off; the fix round removes
    // the trade-off entirely.
    expect(
      isDevFacingText('قمنا بترحيل 22 صورة من هاتفك القديم')
    ).toBe(false);
    expect(isDevFacingText('قمت بترحيل 22 صورة')).toBe(false);
    expect(isDevFacingText('قمنا بترحيل 5 صور')).toBe(false);
    expect(isDevFacingText('قمنا بترحيل صورك القديمة')).toBe(false);
    expect(isDevFacingText('قمنا بترحيل مكتبة الموسيقى')).toBe(false);
    expect(isDevFacingText('قمنا بترحيل 22 صورة إلى هاتفك')).toBe(false);
    // The same count without the marker still stays (O3).
    expect(isDevFacingText('ترحيل 22 صورة من هاتفك القديم')).toBe(false);
    // The boundary: a bare definite «الملفات» is NOT a user thing —
    // «قمت بترحيل الملفات» still drops (the N1 target).
    expect(isDevFacingText('قمت بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قمنا بترحيل الملفات')).toBe(true);
    // ...and a schema number is NOT a user count: «ترحيل 22←23»
    // still drops via the migration-context branch.
    expect(isDevFacingText('ترحيل قاعدة البيانات 22←23')).toBe(true);
  });

  test('N1 fix round 2: the possessive carve-out is a suffix rule, not a noun list (QA-11-FIXROUND D1) + Arabic-Indic digits (D2)', () => {
    // Fix round 2 (QA-11-FIXROUND §6): class (b) was a closed
    // 8-noun wordlist, so any other user-content noun with a
    // 2nd-person possessive dropped — all five cases below STAYED in
    // cycle 10 (open regressions). The rule is the suffix now.
    expect(isDevFacingText('قمت بترحيل بياناتك')).toBe(false);
    expect(isDevFacingText('قمت بترحيل إعداداتك')).toBe(false);
    expect(isDevFacingText('قمت بترحيل جهات اتصالك')).toBe(false);
    expect(isDevFacingText('قمت بترحيل رسائلك')).toBe(false);
    expect(isDevFacingText('قمت بترحيل سجلاتك')).toBe(false);
    // The rule is general, not a list: other nouns and the plural
    // suffix, and two words before the possessive.
    expect(isDevFacingText('قمت بترحيل مكتبتكم')).toBe(false);
    expect(isDevFacingText('قمت بترحيل سجلاتكم')).toBe(false);
    expect(isDevFacingText('قمت بترحيل بيانات جهات اتصالك')).toBe(false);
    // D2: Arabic-Indic digits count as a number in the carve-out.
    expect(isDevFacingText('قمت بترحيل ٢٢ صورة')).toBe(false);
    expect(isDevFacingText('قمنا بترحيل ٢٢ ملفاً')).toBe(false);
    expect(isDevFacingText('ترحيل ٢٢ صورة')).toBe(false);
    // Counter-cases that still drop: bare definite «الملفات» (the
    // N1 target), the DB phrase, and schema ranges in either digit
    // system.
    expect(isDevFacingText('قمت بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قمت بترحيل قاعدة البيانات')).toBe(true);
    expect(isDevFacingText('ترحيل ٢٢←٢٣')).toBe(true);
    expect(isDevFacingText('ترحيل ٢٢ إلى الإصدار الجديد')).toBe(true);
    // The possessive must be the migrated thing, not a later
    // prepositional phrase: a destination/source possessive does
    // NOT rescue the N1 target or a mixed-language bullet.
    expect(isDevFacingText('قمت بترحيل الملفات إلى هاتفك')).toBe(true);
    expect(isDevFacingText('قمت بترحيل files من هاتفك')).toBe(true);
    // ...and a noun phrase with no possessive at all still drops.
    expect(isDevFacingText('قمت بترحيل ملفات التطبيق')).toBe(true);
  });

  test('O1: suffixed past «رحّلت» forms drop — the marker-alone rule still keeps «قم بنقل الملفات»', () => {
    expect(isDevFacingText('رحّلت قاعدة البيانات إلى الخادم الجديد')).toBe(true);
    expect(isDevFacingText('رحّلتُ قاعدة البيانات إلى الخادم الجديد')).toBe(true);
    expect(isDevFacingText('رحّلنا قاعدة البيانات إلى الخادم الجديد')).toBe(true);
    expect(isDevFacingText('رحّلوا قاعدة البيانات إلى الخادم الجديد')).toBe(true);
    expect(isDevFacingText('رحلتم قاعدة البيانات إلى الخادم الجديد')).toBe(true);
    // …but a bare short verb with NO dev token still keeps the text:
    // «قم بنقل الملفات» has the marker «قم» and nothing else.
    expect(isDevFacingText('قم بنقل الملفات')).toBe(false);
    expect(isDevFacingText('رحّل ملفاتك إلى الهاتف الجديد')).toBe(false);
    // And the lookarounds still block «المرحلة» / «مرحّل» / «رحلتنا».
    expect(isDevFacingText('المرحلة الجديدة من التطبيق')).toBe(false);
    expect(isDevFacingText('رحلتنا إلى مكة المكرمة')).toBe(false);
  });

  test('O3: «ترحيل <عدد>» drops only as a schema range now', () => {
    // Schema ranges still drop (live Vibe v1.0.12 cases + variants).
    expect(isDevFacingText('ترحيل 22←23 قبل النشر')).toBe(true);
    expect(isDevFacingText('اختبارات جديدة لترحيل 22←23')).toBe(true);
    expect(isDevFacingText('ترحيل 23 إلى 24 قبل النشر')).toBe(true);
    expect(isDevFacingText('ترحيل 22 → 23 قبل النشر')).toBe(true);
    expect(isDevFacingText('ترحيل 22 -> 23 قبل النشر')).toBe(true);
    expect(isDevFacingText('ترحيل 22 إلى الإصدار الجديد')).toBe(true);
    // …but an ordinary user count stays (the O3 false positive).
    expect(isDevFacingText('ترحيل 22 صورة من هاتفك القديم')).toBe(false);
    expect(isDevFacingText('ترحيل 5 صور')).toBe(false);
    expect(isDevFacingText('ترحيل 22 صورة إلى هاتفك')).toBe(false);
  });

  test('O2/R4: English migration verbs drop, the database token exists', () => {
    expect(isDevFacingText('Run the migration before release')).toBe(true);
    expect(isDevFacingText('Apply the migration before release')).toBe(true);
    expect(isDevFacingText('Deploy the migration before release')).toBe(true);
    expect(isDevFacingText('Execute the migration before release')).toBe(true);
    expect(isDevFacingText('Deploy the database migration')).toBe(true);
    // A bare English token still does not drop on its own.
    expect(isDevFacingText('our database is fast')).toBe(false);
    // Cycle 12, 465: the «update» leak is closed — sentence-initial
    // imperative «update» IS a marker now, anchored to the start so
    // the noun it was excluded for («the migration update is ready»)
    // still stays. The old expectation below (false) pinned the
    // documented leak; the narrow fix removes it.
    expect(isDevFacingText('Update the database schema before release')).toBe(
      true
    );
    expect(isDevFacingText('the migration update is ready')).toBe(false);
  });

  test('R1/R2: «مشغل» / «تنفذ» / «منفذ» no longer drop user text', () => {
    expect(isDevFacingText('مشغل الموسيقى عبر Supabase')).toBe(false);
    expect(isDevFacingText('تنفذ الخطة عبر Supabase')).toBe(false);
    expect(isDevFacingText('ستنفذ الخطة عبر Supabase')).toBe(false);
    expect(isDevFacingText('منفذ الشحن عبر Supabase')).toBe(false);
    // …while real instructions still drop — including a «و»-prefixed
    // true verb, which the exception scrub deliberately does not touch.
    expect(isDevFacingText('نفّذ ترحيلات قاعدة البيانات')).toBe(true);
    expect(isDevFacingText('طبّقها على قاعدة البيانات')).toBe(true);
    expect(isDevFacingText('شغّل الترحيل قبل النشر')).toBe(true);
    expect(isDevFacingText('ونفّذ ترحيل قاعدة البيانات')).toBe(true);
  });

  test('R3: a thanks heading keeps its section; bare boundaries bite too', () => {
    const withHeading = (heading: string): NoteBlock[] => [
      { kind: 'heading', text: heading },
      { kind: 'paragraph', text: 'شكراً لكم على الدعم.' },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'بعد الشكر.' },
    ];
    const keptSection = (heading: string): NoteBlock[] => [
      { kind: 'heading', text: heading },
      { kind: 'paragraph', text: 'شكراً لكم على الدعم.' },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'بعد الشكر.' },
    ];
    // «للمطورين» IS a whole word here, so boundaries alone do not
    // save it — the thanks carve-out is what keeps the section.
    expect(filterDevBlocks(withHeading('شكراً للمطورين'))).toEqual(
      keptSection('شكراً للمطورين')
    );
    expect(filterDevBlocks(withHeading('شكراً للمطورين على الدعم'))).toEqual(
      keptSection('شكراً للمطورين على الدعم')
    );
    expect(filterDevBlocks(withHeading('Thanks to the developers'))).toEqual(
      keptSection('Thanks to the developers')
    );
    // Boundary effect on the first alternative: «للمطورون» is no
    // longer a dev heading (letter after «للمطور»), while the
    // standalone «المطورون» still opens a dev section.
    expect(filterDevBlocks(withHeading('للمطورون'))).toEqual(
      keptSection('للمطورون')
    );
    expect(
      filterDevBlocks(withHeading('ملاحظات المطورون'))
    ).toEqual([
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'بعد الشكر.' },
    ]);
  });

  test('R10: a ##### / ###### line after a bullet is a heading, not a join', () => {
    expect(parseBlocks('- ميزة\n  ##### عنوان')).toEqual([
      { kind: 'list', items: ['ميزة'] },
      { kind: 'heading', text: 'عنوان' },
    ]);
    expect(parseBlocks('- ميزة\n  ###### عنوان')).toEqual([
      { kind: 'list', items: ['ميزة'] },
      { kind: 'heading', text: 'عنوان' },
    ]);
    expect(parseBlocks('##### عنوان')).toEqual([
      { kind: 'heading', text: 'عنوان' },
    ]);
    expect(parseBlocks('###### عنوان')).toEqual([
      { kind: 'heading', text: 'عنوان' },
    ]);
  });

  test('R11: a dev-worded heading drops alone — its section is filtered bullet by bullet', () => {
    const blocks: NoteBlock[] = [
      { kind: 'heading', text: 'ترحيل قاعدة البيانات' },
      { kind: 'paragraph', text: 'أصلحنا الخطأ في الشاشة الرئيسية.' },
      { kind: 'list', items: ['نفّذ الترحيل قبل النشر', 'ميزة جديدة'] },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'شكراً لكم.' },
    ];
    // The heading itself is dev-facing text, so it goes — but the
    // user paragraph and the user bullet under it survive; only the
    // dev bullet drops.
    expect(filterDevBlocks(blocks)).toEqual([
      { kind: 'paragraph', text: 'أصلحنا الخطأ في الشاشة الرئيسية.' },
      { kind: 'list', items: ['ميزة جديدة'] },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'شكراً لكم.' },
    ]);
    // Control: a real dev heading (DEV_HEADING_PATTERN) still drops
    // its whole section, user paragraph included.
    expect(
      filterDevBlocks([
        { kind: 'heading', text: 'ملاحظات المطوّر' },
        { kind: 'paragraph', text: 'أصلحنا الخطأ في الشاشة الرئيسية.' },
        { kind: 'heading', text: 'ملاحظات' },
        { kind: 'paragraph', text: 'شكراً لكم.' },
      ])
    ).toEqual([
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'شكراً لكم.' },
    ]);
  });
});

describe('cycle 10 — 452 (machine preamble) / 453 (internal headings) / 455 (orphan headings)', () => {
  // MA v1.4.1+326 preamble, reconstructed from the live body
  // (RESEARCH-10 §أ-2/1): label + raw commit line + build line +
  // APK-details label + 4 build bullets + xdelta line + literal ---,
  // then the real changelog.
  const MA_PREAMBLE_BODY = [
    '📝 رسالة commit التي بُني منها هذا التحديث:',
    '`v1.4.1: delete app/src/test/java/com/qabas/app/VibeCostTrackerTest.kt [skip ci]`',
    '🚀 Automated build from commit 4f2aebc...',
    '📦 APK Details:',
    '- Build Number: 326',
    '- Built at: 2026-12-04 08:33 UTC',
    '- Branch: main',
    '- Workflow Run: 123456',
    '👇 xdelta updates are generated from this release.',
    '---',
    '⚡ تحديث فائق السرعة عبر xdelta3 يوفّر البيانات.',
    '- ملف Patch صغير للتنزيل',
    '- توفير 67% من البيانات',
    '- توافق تلقائي مع الإصدارات السابقة',
  ].join('\n');

  test('452: the machine preamble is stripped before filtering/truncation', () => {
    const blocks = parseBlocks(MA_PREAMBLE_BODY);
    const stripped = stripMachinePreamble(blocks);
    const text = JSON.stringify(stripped);
    expect(text).not.toContain('رسالة commit');
    expect(text).not.toContain('VibeCostTrackerTest');
    expect(text).not.toContain('Automated build');
    expect(text).not.toContain('APK Details');
    expect(text).not.toContain('Build Number');
    expect(text).not.toContain('xdelta updates are generated');
    expect(text).not.toContain('---');
    // The user-facing xdelta section and the real changelog survive.
    expect(text).toContain('تحديث فائق السرعة عبر xdelta3');
    expect(text).toContain('توفير 67% من البيانات');
    // Through the real pipeline (filter → truncate, compact mode):
    // the 3-bullet budget is spent on USER bullets, not build data.
    const filtered = filterDevBlocks(blocks);
    const { visible, totalBullets, hiddenBullets } =
      truncateCompactBlocks(filtered);
    expect(totalBullets).toBe(3);
    expect(hiddenBullets).toBe(0);
    expect(visible).toEqual([
      {
        kind: 'paragraph',
        text: '⚡ تحديث فائق السرعة عبر xdelta3 يوفّر البيانات.',
      },
      {
        kind: 'list',
        items: [
          'ملف Patch صغير للتنزيل',
          'توفير 67% من البيانات',
          'توافق تلقائي مع الإصدارات السابقة',
        ],
      },
    ]);
  });

  test('452: a lone «---» paragraph drops anywhere; user dashes do not', () => {
    expect(
      stripMachinePreamble([
        { kind: 'paragraph', text: 'نص للمستخدم' },
        { kind: 'paragraph', text: '---' },
        { kind: 'paragraph', text: 'نص آخر' },
      ])
    ).toEqual([
      { kind: 'paragraph', text: 'نص للمستخدم' },
      { kind: 'paragraph', text: 'نص آخر' },
    ]);
    // A dash inside real text is not a rule line.
    expect(
      stripMachinePreamble([
        { kind: 'paragraph', text: 'خيار جديد — الوضع الليلي' },
      ])
    ).toEqual([{ kind: 'paragraph', text: 'خيار جديد — الوضع الليلي' }]);
  });

  test('453: «إصلاحات داخلية» and exact «اختبارات» headings open dev sections', () => {
    const withHeading = (heading: string): NoteBlock[] => [
      { kind: 'heading', text: heading },
      { kind: 'paragraph', text: 'مرساة مقطع tombstone، signal 11 (SIGSEGV).' },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'شكراً لكم.' },
    ];
    const after = [
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'شكراً لكم.' },
    ];
    expect(
      filterDevBlocks(withHeading('إصلاحات داخلية (لا تغيير ظاهري مباشر)'))
    ).toEqual(after);
    expect(filterDevBlocks(withHeading('إصلاحات داخلية'))).toEqual(after);
    expect(filterDevBlocks(withHeading('اختبارات'))).toEqual(after);
    // …but plain «إصلاحات» is MIXED (user fixes live under it) and
    // «اختبارات جديدة» is not the exact heading — both stay.
    const mixed = withHeading('إصلاحات');
    expect(JSON.stringify(filterDevBlocks(mixed))).toContain(
      'مرساة مقطع tombstone'
    );
    expect(
      JSON.stringify(filterDevBlocks(withHeading('اختبارات جديدة')))
    ).toContain('مرساة مقطع tombstone');
    // «ملاحظات» stays user-facing.
    expect(
      JSON.stringify(filterDevBlocks(withHeading('ملاحظات')))
    ).toContain('مرساة مقطع tombstone');
  });

  test('455: a heading whose section shows zero bullets drops in compact mode', () => {
    const blocks: NoteBlock[] = [
      { kind: 'heading', text: 'قسم أول' },
      {
        kind: 'list',
        items: ['أ', 'ب', 'ج', 'د', 'هـ'],
      },
      { kind: 'heading', text: 'جديد في v1.0.8' },
      { kind: 'list', items: ['و', 'ز'] },
    ];
    const { visible, totalBullets, hiddenBullets } = truncateCompactBlocks(
      blocks,
      3
    );
    expect(totalBullets).toBe(7);
    expect(hiddenBullets).toBe(4);
    expect(visible).toEqual([
      { kind: 'heading', text: 'قسم أول' },
      { kind: 'list', items: ['أ', 'ب', 'ج'] },
    ]);
    // A heading above a visible paragraph stays; a trailing heading
    // with nothing after it goes.
    expect(
      truncateCompactBlocks(
        [
          { kind: 'heading', text: 'ملاحظات' },
          { kind: 'paragraph', text: 'نص يراه المستخدم.' },
          { kind: 'list', items: ['أ', 'ب', 'ج', 'د'] },
        ],
        0
      ).visible
    ).toEqual([
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'paragraph', text: 'نص يراه المستخدم.' },
    ]);
    expect(
      truncateCompactBlocks(
        [
          { kind: 'list', items: ['أ', 'ب', 'ج'] },
          { kind: 'heading', text: 'النهاية' },
        ],
        3
      ).visible
    ).toEqual([{ kind: 'list', items: ['أ', 'ب', 'ج'] }]);
  });
});

describe('cycle 12 — 460 (cumulative bodies) / fix-round-2 findings / 464 / 465', () => {
  test('460: a cumulative AW body shows only its newest version section (RESEARCH-11 B1)', () => {
    // Mirrors the live AW v1.0.12 shape (5 version sections, 42
    // bullets) with short bullets: only the v1.0.12 section survives,
    // and the compact counter counts 2, not 8.
    const body = [
      '## ما الجديد في v1.0.12',
      '',
      '- ميزة جديدة أ',
      '- ميزة جديدة ب',
      '',
      '## ما الجديد في v1.0.11',
      '',
      '- ميزة قديمة أ',
      '- ميزة قديمة ب',
      '- ميزة قديمة ج',
      '',
      '## جديد في v1.0.10',
      '',
      '- ميزة أقدم أ',
      '- ميزة أقدم ب',
      '',
      '## جديد في v1.0.9',
      '',
      '- ميزة أقدم جداً',
    ].join('\n');
    const blocks = filterDevBlocks(parseBlocks(body));
    expect(blocks).toEqual([
      { kind: 'heading', text: 'ما الجديد في v1.0.12' },
      { kind: 'list', items: ['ميزة جديدة أ', 'ميزة جديدة ب'] },
    ]);
    expect(truncateCompactBlocks(blocks).totalBullets).toBe(2);
  });

  test('460: the newest section wins by version number, not position; generic headings stay', () => {
    // Oldest-first order: the v1.0.11 section (newest by number) is
    // kept even though it is second, and the generic «ما الجديد»
    // section (no version number) is never a version section.
    const body = [
      '## ما الجديد',
      '',
      '- مقدمة عامة',
      '',
      '## جديد في v1.0.9',
      '',
      '- قديم',
      '',
      '## جديد في v1.0.11',
      '',
      '- جديد',
    ].join('\n');
    expect(filterDevBlocks(parseBlocks(body))).toEqual([
      { kind: 'heading', text: 'ما الجديد' },
      { kind: 'list', items: ['مقدمة عامة'] },
      { kind: 'heading', text: 'جديد في v1.0.11' },
      { kind: 'list', items: ['جديد'] },
    ]);
    // A single-section body is untouched.
    expect(
      dropOlderVersionSections(parseBlocks('## جديد في v1.0.8\n\n- أ'))
    ).toEqual([
      { kind: 'heading', text: 'جديد في v1.0.8' },
      { kind: 'list', items: ['أ'] },
    ]);
    // «الجديد في هذا الإصدار» names no version: kept as-is.
    expect(
      dropOlderVersionSections(
        parseBlocks('## الجديد في هذا الإصدار\n\n- أ\n\n## ملاحظات\n\n- ب')
      )
    ).toEqual([
      { kind: 'heading', text: 'الجديد في هذا الإصدار' },
      { kind: 'list', items: ['أ'] },
      { kind: 'heading', text: 'ملاحظات' },
      { kind: 'list', items: ['ب'] },
    ]);
  });

  test('cycle 12 §7: fused preposition+pronoun never rescues (QA-11-FIXROUND2 §1.4/§2.2)', () => {
    // «إليك/منك/لك/معك/بك/فيك/عليك/عنك» end in the possessive
    // suffix but are a destination/source phrase, not the migrated
    // thing — all of these drop now (they stayed in cycle 11).
    for (const fused of [
      'إليك',
      'منك',
      'لك',
      'معك',
      'بك',
      'فيك',
      'عليك',
      'عنك',
    ]) {
      expect(isDevFacingText(`قمت بترحيل الملفات ${fused}`)).toBe(true);
    }
    for (const fused of ['لكم', 'إليكم', 'منكم']) {
      expect(isDevFacingText(`قمنا بترحيل قاعدة البيانات ${fused}`)).toBe(
        true
      );
    }
    expect(isDevFacingText('قام بترحيل قاعدة البيانات إليك')).toBe(true);
  });

  test('cycle 12 §7: partitive «من» does not block the rescue (QA-11-FIXROUND2 §1.4/§2.3)', () => {
    // «نسخة/جزء/بعض من ملفاتك» = a copy OF your files — user text.
    expect(isDevFacingText('قمت بترحيل نسخة من ملفاتك')).toBe(false);
    expect(isDevFacingText('قمت بترحيل جزء من صورك')).toBe(false);
    expect(isDevFacingText('قمت بترحيل نسخة احتياطية من بياناتك')).toBe(
      false
    );
    expect(isDevFacingText('قمت بترحيل بعض من رسائلك')).toBe(false);
    // Source-«من» still blocks: no partitive noun before it.
    expect(isDevFacingText('قمت بترحيل الصور من ألبومك')).toBe(true);
    expect(isDevFacingText('قمت بترحيل files من هاتفك')).toBe(true);
  });

  test('cycle 12 §7: the 3-word gap stays (QA-11-FIXROUND2 §1.4)', () => {
    // «بيانات المستخدم الخاصة بك» — three words before the
    // possessive, and «بك» after «الخاصة» is "your own", not a
    // destination. It dropped in cycle 11; it stays now.
    expect(isDevFacingText('قمت بترحيل بيانات المستخدم الخاصة بك')).toBe(
      false
    );
    expect(isDevFacingText('قمت بترحيل بيانات المستخدم الخاصة بكم')).toBe(
      false
    );
    // The guards still hold: a destination «إلى» before the
    // possessive drops, and the plain N1 target drops.
    expect(isDevFacingText('قمت بترحيل الملفات إلى هاتفك')).toBe(true);
    expect(isDevFacingText('قمت بترحيل الملفات')).toBe(true);
  });

  test('465: sentence-initial imperative «update» drops next to a token; the noun stays', () => {
    expect(
      isDevFacingText('Update the database schema before release')
    ).toBe(true);
    expect(isDevFacingText('Update the migration before release')).toBe(
      true
    );
    // The noun mid-sentence is not an imperative — the O2/R4 reason
    // «update» was left out in the first place.
    expect(isDevFacingText('the migration update is ready')).toBe(false);
    expect(isDevFacingText('The database update is ready')).toBe(false);
    // No token at all: no drop, even sentence-initial.
    expect(isDevFacingText('Update the app to the latest version')).toBe(
      false
    );
    // Not sentence-initial: «Please update …» is not the imperative
    // the narrow fix targets.
    expect(isDevFacingText('Please update the database schema')).toBe(
      false
    );
  });

  test('464: tombstone/SIGSEGV/ANR vocabulary stays — authoring convention, not a pattern', () => {
    // The only live occurrences (Vibe v1.0.12/v1.0.11, RESEARCH-11
    // §أ-4) describe a diagnostic feature's coverage — user-facing
    // text, not an instruction. No keyword pattern is added for
    // them; the convention lives in the ReleaseNotes header comment.
    expect(
      isDevFacingText(
        'مقطع tombstone المرسَل إلى Gemini صار يحوي سطر إشارة SIGSEGV وسطور pc'
      )
    ).toBe(false);
    expect(
      isDevFacingText(
        'استخلاص مقطع العطل صار يغطي الأعطال الأصلية SIGSEGV والتجمّد ANR'
      )
    ).toBe(false);
  });
});

describe('cycle 12 — 466 (Sadiq template) / 467 (dependency upgrades) / 468 (standing paragraphs)', () => {
  test('466: the 7 Sadiq template bullets drop; new bullets stay (RESEARCH-12 B1)', () => {
    const body = [
      '## الجديد في هذا الإصدار',
      '',
      '- ميزة جديدة أ.',
      '- مصحف متكامل على الويب: قراءة بالرسم العثماني، تلاوة القراء، تفسير، حفظ، وتتبع الختمة.',
      '- مصحف متكامل على الويب: قراءة بالرسم العثماني، تلاوة القراء، تفسير، وتتبع الختمة.',
      '- فحص التحديث داخل التطبيق: بطاقة عند فتح التطبيق عند وجود تحديث جديد مع زرّي «تحديث» و«لا تذكرني اليوم»، وقسم «التحديثات» في الإعدادات يعرض الإصدار الحالي ويتيح التحقق اليدوي من وجود تحديث.',
      '- تمييز أصفر شفاف للآية الحالية مباشرة على صفحة المصحف يواكب الصوت وانتقال الصفحات.',
      '- قائمة خيارات شبكية مدمجة ومنظمة لشاشات الهواتف.',
      '- تذكيرات محلية بإشعارات أندرويد.',
      '- مخطط الرابط المخصص: sadiqalmuslim (يفتح التطبيق من زر «افتح التطبيق» في المعرض).',
      '- بصمة SHA-256 للشهادة: 04:A8:D1:6F:F7:6C:60:26:4F:DA:79:9D:22:3F:7B:57:96:3A:8D:85:06:71:26:1C:D8:C4:97:02:EB:34:B8:59',
      '- ميزة جديدة ب.',
    ].join('\n');
    const filtered = filterDevBlocks(parseBlocks(body));
    const bullets = filtered
      .filter((b) => b.kind === 'list')
      .flatMap((b) => (b.kind === 'list' ? b.items : []));
    expect(bullets).toEqual(['ميزة جديدة أ.', 'ميزة جديدة ب.']);
    // Live proof (sweep qa/sweep12-diff.ts): v1.4.17 15→8, v1.4.14
    // 15→6 (7 template + 2 upgrade), v1.4.15 17→12 (5 template).
  });

  test('466: a similarly-worded NEW bullet stays — the AW false positive', () => {
    // The bare prefix «فحص التحديث داخل التطبيق:» also matches two
    // genuine AW feature bullets; the pattern requires the Sadiq
    // template's own continuation, so these stay.
    expect(
      filterDevBlocks(
        parseBlocks(
          '- فحص التحديث داخل التطبيق: يفحص وجود إصدار جديد صامتاً عند فتح التطبيق (مرة واحدة في اليوم كحد أقصى)، ويعرض بطاقة «يوجد تحديث جديد» مع زرّي «تحديث» و«لا تذكرني اليوم».'
        )
      )
        .filter((b) => b.kind === 'list')
        .flatMap((b) => (b.kind === 'list' ? b.items : [])).length
    ).toBe(1);
    expect(
      filterDevBlocks(
        parseBlocks(
          '- فحص التحديث عند الفتح يعيد المحاولة لاحقاً في اليوم نفسه إن فشل الاتصال.'
        )
      )
        .filter((b) => b.kind === 'list')
        .flatMap((b) => (b.kind === 'list' ? b.items : [])).length
    ).toBe(1);
  });

  test('467: dependency/CI/workflow upgrade bullets drop — marker + token (RESEARCH-12 B2)', () => {
    expect(
      isDevFacingText(
        'تحديث تقني: ترقية KSP إلى 2.3.14 لإزالة تعليق غير ضار كان يظهر في سجل البناء، وحذف دالة قديمة بلا استخدام.'
      )
    ).toBe(true);
    expect(
      isDevFacingText(
        'رفع رقم الإصدار إلى 1.0.13 — والحجم الدقيق يُقاس من بناء النشر التلقائي بعد النشر فقط.'
      )
    ).toBe(true);
    expect(
      isDevFacingText(
        'إصلاح سير عمل النشر: ملاحظات الإصدار صارت تُقرأ من ملف `RELEASE_NOTES.md` في المستودع بدل نسخة مضمّنة في سير العمل.'
      )
    ).toBe(true);
    expect(
      isDevFacingText(
        'سير العمل يشغّل الآن اختبارات الوحدة (testDebugUnitTest) قبل البناء — 14 اختباراً لآلة حالات الاختبار.'
      )
    ).toBe(true);
    expect(
      isDevFacingText(
        'إصلاح تحذيرات سير العمل: ترقية إجراءات GitHub إلى Node 24 (actions/checkout@v5 وactions/setup-node@v5 وactions/setup-java@v5).'
      )
    ).toBe(true);
    expect(
      isDevFacingText(
        'حارس في CI يفشل البناء إن اختلف رقم الإصدار بين package.json وفحص التحديث وbuild.gradle وسير العمل.'
      )
    ).toBe(true);
    expect(
      isDevFacingText(
        'إصلاح انحراف ملف القفل (esbuild) فأصبح `npm ci` يعمل من جديد، وترقية إجراءات سير العمل المهملة (setup-java v5 وNode 24).'
      )
    ).toBe(true);
    expect(
      isDevFacingText(
        'تصحيح نص ملاحظات الإصدار: إجراءات سير العمل على Node 22 (لا 24).'
      )
    ).toBe(true);
    // The archive precedent the pattern catches beyond the
    // researcher's seven: a release-workflow actions bump.
    expect(
      isDevFacingText(
        'تحديث إجراءات سير الإصدار إلى actions/checkout@v5 وactions/setup-java@v5.'
      )
    ).toBe(true);
  });

  test('467: bare «ترقية» never drops — the v1.0.14 boot-crash fix stays', () => {
    expect(
      isDevFacingText(
        'إصلاح كراش عند الإقلاع: قاعدة البيانات كانت ترفض الترقية من النسخ السابقة (جدول المهام ينقصه ثلاثة أعمدة)، فكان التطبيق يغلق فور فتحه. هذا الإصدار يرقّي قاعدة البيانات ويحفظ محادثاتك ومهامك.'
      )
    ).toBe(false);
    // The borderline: a user-visible timing fix described with code
    // terms has no upgrade token, so it stays.
    expect(
      isDevFacingText(
        'تصليب: علم تحميل التوقيتات يُمسح دائماً (try/finally)؛ تكرار محدود مسلَّح بلا حدود توقيت عند نهاية المسار يُلغى بدل بقائه مسلَّحاً؛ ذاكرة توقيتات الآيات تنتهي بعد ٢٤ ساعة.'
      )
    ).toBe(false);
  });

  test('468: standing paragraphs drop — WorkManager, install, fingerprint, bank line (RESEARCH-12 B3)', () => {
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
      '- بنك الأسئلة ما زال 1000 سؤال فريد (35 سؤالاً أساسياً + 965 سؤالاً موسعاً، إضافة إلى 20 سؤال حفظ)، بلا إضافة أو حذف لأي سؤال.',
      '- إصلاح حقيقي للمستخدم.',
    ].join('\n');
    const filtered = filterDevBlocks(parseBlocks(body));
    const kept = filtered.flatMap((b) =>
      b.kind === 'list' ? b.items : b.kind === 'paragraph' ? [b.text] : []
    );
    expect(kept).toEqual(['إصلاح حقيقي للمستخدم.']);
    // The old install wording drops too.
    expect(
      filterDevBlocks(
        parseBlocks(
          'للتثبيت: حمل app-release.apk وثبته على الهاتف. يفضل إزالة النسخة السابقة أولا ثم تثبيت هذه النسخة.'
        )
      ).length
    ).toBe(0);
  });
});

describe('cycle 13 — F1 (Node إلى N) / F2+F3 (drop the generic «سير العمل» token)', () => {
  test('F1: «ترقية Node إلى N» drops now (QA-12 F1)', () => {
    expect(
      isDevFacingText('ترقية Node إلى 24 لتحسين سرعة التشغيل')
    ).toBe(true);
    expect(isDevFacingText('ترقية Node إلى ٢٤ لتحسين الأداء')).toBe(true);
    // The direct form still drops.
    expect(
      isDevFacingText(
        'إصلاح تحذيرات سير العمل: ترقية إجراءات GitHub إلى Node 24 (actions/checkout@v5).'
      )
    ).toBe(true);
  });

  test('F2/F3: the two user bullets stay once the generic token is gone', () => {
    expect(isDevFacingText('إصلاح سير العمل اليومي للمستخدمين')).toBe(
      false
    );
    expect(
      isDevFacingText('أضفنا حارس تذكيرات ينظّم سير العمل اليومي')
    ).toBe(false);
    // The markers themselves stay load-bearing: the CI guard and
    // the release-workflow fix still drop via their specific tokens.
    expect(
      isDevFacingText(
        'حارس في CI يفشل البناء إن اختلف رقم الإصدار بين package.json وفحص التحديث وbuild.gradle وسير العمل.'
      )
    ).toBe(true);
    expect(
      isDevFacingText(
        'إصلاح سير عمل النشر: ملاحظات الإصدار صارت تُقرأ من ملف `RELEASE_NOTES.md` في المستودع.'
      )
    ).toBe(true);
  });
});

describe('cycle 13 — cross-version drop (reviewer item 2)', () => {
  const sibaqPrev =
    'الحفاظ الكامل على كل مميزات v1.5.4، بما فيها بنك الأسئلة (1000 سؤال) وبقاء تسجيل الدخول بـ Google داخل تطبيق أندرويد.';
  const sibaqCurr =
    'الحفاظ الكامل على كل مميزات v1.5.5، بما فيها بنك الأسئلة (1000 سؤال) وبقاء تسجيل الدخول بـ Google داخل تطبيق أندرويد.';

  test('a preservation bullet identical to the previous version drops (exact normalized match)', () => {
    const blocks = filterDevBlocks(parseBlocks(`- ${sibaqPrev}\n- ميزة جديدة`));
    const out = dropRepeatedFromPreviousVersion(blocks, [`- ${sibaqPrev}`]);
    expect(out).toEqual([{ kind: 'list', items: ['ميزة جديدة'] }]);
  });

  test('a repeated NON-preservation bullet stays — the rule is preservation-only', () => {
    // The general rule (drop any bullet identical to the previous
    // version's) was measured on the frozen corpus and dropped 105
    // bullets (visible 600 → 489): it gutted Muslim Assistant's
    // rows (its 3 delta bullets repeat in all 28 versions — the
    // file name and size DO change per version) and Sibaq v1.1–v1.3's
    // whole feature lists. A repeated feature announcement IS the
    // version's content, so only preservation statements drop.
    const blocks = filterDevBlocks(
      parseBlocks('- ميزة جديدة\n- نص مكرر حرفياً')
    );
    const out = dropRepeatedFromPreviousVersion(blocks, [
      '- نص مكرر حرفياً\n- شيء آخر',
    ]);
    expect(out).toEqual(blocks);
    // The live case: MA's «توافق تلقائي» line is identical in all
    // 28 versions and must stay in every row.
    const compat =
      'توافق تلقائي: يتم تثبيت التحديث وتطبيقه تلقائياً داخل التطبيق لجميع المعماريات (ARM64 / ARMv7 / x86_64).';
    const maBlocks = filterDevBlocks(parseBlocks(`- ${compat}`));
    expect(
      dropRepeatedFromPreviousVersion(maBlocks, [`- ${compat}`])
    ).toEqual(maBlocks);
  });

  test('a bullet differing only in the named version drops (Sibaq «الحفاظ الكامل…»)', () => {
    const blocks = filterDevBlocks(parseBlocks(`- ${sibaqCurr}\n- ميزة جديدة`));
    const out = dropRepeatedFromPreviousVersion(blocks, [`- ${sibaqPrev}`]);
    expect(out).toEqual([{ kind: 'list', items: ['ميزة جديدة'] }]);
  });

  test('a bullet that adds content stays (Sibaq v1.5.9 adds the deep link)', () => {
    const prev =
      'الحفاظ الكامل على كل مميزات v1.5.7، بما فيها بنك الأسئلة (1000 سؤال) وبقاء تسجيل الدخول بـ Google داخل تطبيق أندرويد.';
    const curr =
      'الحفاظ الكامل على كل مميزات v1.5.8، بما فيها الرابط العميق sibaqalmaalumat://?room=CODE وبنك الأسئلة (1000 سؤال) وبقاء تسجيل الدخول بـ Google داخل تطبيق أندرويد.';
    const blocks = filterDevBlocks(parseBlocks(`- ${curr}`));
    expect(dropRepeatedFromPreviousVersion(blocks, [`- ${prev}`])).toEqual(
      blocks
    );
  });

  test('no previous body → nothing drops; paragraphs and headings are untouched', () => {
    const blocks = filterDevBlocks(
      parseBlocks('مقدمة\n\n- نص\n\n## عنوان\n\n- نص آخر')
    );
    expect(dropRepeatedFromPreviousVersion(blocks, [])).toEqual(blocks);
    expect(dropRepeatedFromPreviousVersion(blocks, [])).toEqual(blocks);
    // A repeated PARAGRAPH is not a bullet: the rule is bullets-only.
    const withPara = filterDevBlocks(parseBlocks('فقرة مكررة\n\n- نص'));
    expect(
      dropRepeatedFromPreviousVersion(withPara, ['فقرة مكررة\n\n- نص آخر'])
    ).toEqual(withPara);
  });

  test('the phone-agent v1.0.14 boot-crash fix stays in its own row', () => {
    // The crash bullet is NOT in v1.0.13's body, so the rule must
    // not touch it — the guardrail from the brief.
    const crash =
      'إصلاح كراش عند الإقلاع: قاعدة البيانات كانت ترفض الترقية من النسخ السابقة (جدول المهام ينقصه ثلاثة أعمدة)، فكان التطبيق يغلق فور فتحه. هذا الإصدار يرقّي قاعدة البيانات ويحفظ محادثاتك ومهامك.';
    const blocks = filterDevBlocks(parseBlocks(`- ${crash}\n- ميزة أخرى`));
    const prevBody =
      '- ميزة سابقة\n- للتثبيت: حمّل app-release.apk وثبّته فوق النسخة الحالية دون حذفها.';
    expect(dropRepeatedFromPreviousVersion(blocks, [prevBody])).toEqual(
      blocks
    );
  });

  test('Sadiq v1.4.17 notes stay — their repeat skips v1.4.16 (documented limit)', () => {
    // v1.4.17 repeats v1.4.15's two notes verbatim, but its
    // immediate previous version v1.4.16 has neither — so a
    // single-previous-body comparison cannot catch them. Pinned
    // here so the single-body behaviour stays visible.
    // Cycle 14, 479 (V5): in the real wiring the row passes ALL
    // earlier bodies, so v1.4.15 IS in the list and the notes DO
    // drop there (see the cycle-14 479 test above) — this test
    // pins only the one-body case, not the shipped behaviour.
    const note1 =
      'ملاحظة: دعم Android Auto غير ممكن من تطبيق Capacitor الويب (يحتاج خدمة وسائط أصلية) — لم يُبنَ ولم يُدَّعَ؛ أزرار سماعات البلوتوث تعمل عبر MediaSession.';
    const note2 =
      'ملاحظة: أزرار شاشة القفل تعمل ما دام التطبيق يعمل في الخلفية فقط — لا توجد خدمة أمامية (foreground service) تُبقي الصوت بعد إغلاق عملية التطبيق.';
    const curr = filterDevBlocks(parseBlocks(`- ${note1}\n- ${note2}`));
    const prevV1416 =
      '• زر «استمع» جديد في صفحة السورة\n• 5 قرّاء جدد — أصبح المجموع 10 قرّاء.';
    expect(dropRepeatedFromPreviousVersion(curr, [prevV1416])).toEqual(curr);
  });
});

describe('cycle 13 — standing-info card (reviewer item 3)', () => {
  const sadiqBody = [
    '## الجديد في هذا الإصدار',
    '',
    '- ميزة جديدة أ.',
    '- مصحف متكامل على الويب: قراءة بالرسم العثماني، تلاوة القراء، تفسير، حفظ، وتتبع الختمة.',
    '- فحص التحديث داخل التطبيق: بطاقة عند فتح التطبيق عند وجود تحديث جديد مع زرّي «تحديث» و«لا تذكرني اليوم»، وقسم «التحديثات» في الإعدادات يعرض الإصدار الحالي ويتيح التحقق اليدوي من وجود تحديث.',
    '- تمييز أصفر شفاف للآية الحالية مباشرة على صفحة المصحف يواكب الصوت وانتقال الصفحات.',
    '- قائمة خيارات شبكية مدمجة ومنظمة لشاشات الهواتف.',
    '- تذكيرات محلية بإشعارات أندرويد.',
    '- مخطط الرابط المخصص: sadiqalmuslim (يفتح التطبيق من زر «افتح التطبيق» في المعرض).',
    '- بصمة SHA-256 للشهادة: 04:A8:D1:6F:F7:6C:60:26:4F:DA:79:9D:22:3F:7B:57:96:3A:8D:85:06:71:26:1C:D8:C4:97:02:EB:34:B8:59',
    '- ميزة جديدة ب.',
  ].join('\n');

  test('extractStandingInfo returns the template lines, in order, from the newest body', () => {
    expect(extractStandingInfo(sadiqBody)).toEqual([
      'مصحف متكامل على الويب: قراءة بالرسم العثماني، تلاوة القراء، تفسير، حفظ، وتتبع الختمة.',
      'فحص التحديث داخل التطبيق: بطاقة عند فتح التطبيق عند وجود تحديث جديد مع زرّي «تحديث» و«لا تذكرني اليوم»، وقسم «التحديثات» في الإعدادات يعرض الإصدار الحالي ويتيح التحقق اليدوي من وجود تحديث.',
      'تمييز أصفر شفاف للآية الحالية مباشرة على صفحة المصحف يواكب الصوت وانتقال الصفحات.',
      'قائمة خيارات شبكية مدمجة ومنظمة لشاشات الهواتف.',
      'تذكيرات محلية بإشعارات أندرويد.',
      'مخطط الرابط المخصص: sadiqalmuslim (يفتح التطبيق من زر «افتح التطبيق» في المعرض).',
      'بصمة SHA-256 للشهادة: 04:A8:D1:6F:F7:6C:60:26:4F:DA:79:9D:22:3F:7B:57:96:3A:8D:85:06:71:26:1C:D8:C4:97:02:EB:34:B8:59',
    ]);
  });

  test('extractStandingInfo covers install + WorkManager + fingerprint placeholder lines', () => {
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
    expect(extractStandingInfo(body)).toEqual([
      'ملاحظة عن الأذونات: مكتبة WorkManager 2.12.0 تدمج إذنَي FOREGROUND_SERVICE و WAKE_LOCK (عاديان، بلا طلب من المستخدم) في الـ APK المدمج؛ التطبيق نفسه لا يستدعي setForeground ولا يمسك WakeLock.',
      'للتثبيت: حمّل app-release.apk وثبّته فوق النسخة الحالية دون حذفها — لا تحذف التطبيق أولاً، حتى تبقى محادثاتك ومهامك.',
      'البصمة:',
      'SHA-1: سيطبعها سجل البناء (apksigner)',
      'SHA-256: سيطبعها سجل البناء (apksigner)',
    ]);
  });

  test('a body with no standing text → empty; and no line is shown twice (card vs notes)', () => {
    expect(extractStandingInfo('- ميزة جديدة أ.\n- إصلاح عطل.')).toEqual(
      []
    );
    expect(extractStandingInfo('')).toEqual([]);
    // Every extracted line is dropped from the notes list of the
    // same body — the card is the only place it appears.
    const kept = filterDevBlocks(parseBlocks(sadiqBody)).flatMap((b) =>
      b.kind === 'list' ? b.items : b.kind === 'paragraph' ? [b.text] : []
    );
    for (const line of extractStandingInfo(sadiqBody)) {
      expect(kept).not.toContain(line);
    }
  });
});

describe('cycle 13 — QA-11-FIXROUND2 §7 leftovers', () => {
  test('6a: first-person possessives stay (ملفاتي/ملفاتنا/صورنا)', () => {
    expect(isDevFacingText('قمت بترحيل ملفاتي')).toBe(false);
    expect(isDevFacingText('قمت بترحيل ملفاتنا')).toBe(false);
    expect(isDevFacingText('قمت بترحيل صورنا')).toBe(false);
    expect(isDevFacingText('قمت بترحيل بياناتي')).toBe(false);
    expect(isDevFacingText('قمت بترحيل ملفاتي القديمة')).toBe(false);
    expect(isDevFacingText('قمت بترحيل بيانات المستخدم الخاصة بي')).toBe(
      false
    );
  });

  test('6a: fused first-person prepositions still drop; nisba adjectives do not rescue', () => {
    // A destination/source phrase, not the migrated thing.
    for (const fused of ['إليّ', 'مني', 'لي', 'معي', 'بي', 'فيّ', 'عليّ', 'عني']) {
      expect(isDevFacingText(`قمت بترحيل الملفات ${fused}`)).toBe(true);
    }
    expect(isDevFacingText('قمنا بترحيل قاعدة البيانات إلينا')).toBe(true);
    // «الاحتياطي» ends in ـي but is a nisba adjective (carries
    // «ال»), not a possessive — no rescue.
    expect(isDevFacingText('قمت بترحيل النسخ الاحتياطي')).toBe(true);
    expect(isDevFacingText('قمت بترحيل التخزين السحابي')).toBe(true);
    // The plain N1 target still drops.
    expect(isDevFacingText('قمت بترحيل الملفات')).toBe(true);
  });

  test('6b: numbers in words and English units stay', () => {
    expect(isDevFacingText('قمت بترحيل عشرين صورة')).toBe(false);
    expect(isDevFacingText('قمنا بترحيل خمس صور')).toBe(false);
    expect(isDevFacingText('قمت بترحيل 22 photos')).toBe(false);
    expect(isDevFacingText('قمت بترحيل 22 photo')).toBe(false);
    expect(isDevFacingText('قمنا بترحيل 5 files من هاتفك القديم')).toBe(
      false
    );
    // The schema-range rule still drops: a version number, not a
    // count of user things.
    expect(isDevFacingText('قمت بترحيل 22←23')).toBe(true);
    expect(isDevFacingText('قمنا بترحيل 22 صورة إلى هاتفك')).toBe(false);
  });

  test('6c: dual forms drop with a migration verb, like the singular', () => {
    expect(isDevFacingText('قامتا بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('قمتا بترحيل الملفات')).toBe(true);
    expect(isDevFacingText('رحلا قاعدة البيانات')).toBe(true);
    expect(isDevFacingText('رحلتا قاعدة البيانات')).toBe(true);
    // Guards: no migration token → the dual past is narration;
    // «رحلتنا» (our trip) and «المرحلة» (the stage) never match.
    expect(isDevFacingText('قامتا بإضافة ميزة جديدة')).toBe(false);
    expect(isDevFacingText('رحلتنا إلى الهاتف الجديد')).toBe(false);
    expect(isDevFacingText('المرحلة الثانية من الترحيل')).toBe(false);
  });

  test('6d: «قام بحذف قاعدة البيانات» drops — deleting a database is a dev action', () => {
    expect(isDevFacingText('قام بحذف قاعدة البيانات')).toBe(true);
    expect(isDevFacingText('قمنا بحذف قاعدة البيانات القديمة')).toBe(true);
    // «حذف» alone never drops: no dev token next to it.
    expect(isDevFacingText('حذف الإعلانات من التطبيق')).toBe(false);
    expect(isDevFacingText('حذف صورك')).toBe(false);
    expect(isDevFacingText('حذف حسابك نهائياً')).toBe(false);
  });

  test('6d narrowed: a user-visible removal whose mechanism mentions the database stays (live Sibaq v1.5.2)', () => {
    // The bare «حذف» verb + «قاعدة البيانات» token over-fired on
    // this live bullet (sweep found it: visible 591, not the
    // expected 592): removing a name from the leaderboard IS a
    // user-visible change; the database is the mechanism («سكريبت
    // الحذف المباشر لقاعدة البيانات»), not the object deleted.
    // Only «حذف قاعدة البيانات» — the database itself as direct
    // object — drops.
    expect(
      isDevFacingText(
        'استبعاد وحذف اسم «مؤيد عبدو» من الصدارة والعرض والتخزين المحلي مع إضافة سكريبت الحذف المباشر لقاعدة البيانات.'
      )
    ).toBe(false);
    expect(isDevFacingText('حذف قاعدة بياناتك')).toBe(false);
  });
});

describe('cycle 13 — 7b (tightened 466 prefixes) / CRLF / install tail', () => {
  test('7b: genuine features starting with a template prefix stay', () => {
    expect(
      isDevFacingText(
        'مصحف متكامل على الويب: أضفنا وضع القراءة الليلية'
      )
    ).toBe(false);
    expect(
      filterDevBlocks(
        parseBlocks(
          '- مصحف متكامل على الويب: أضفنا وضع القراءة الليلية'
        )
      ).length
    ).toBe(1);
    expect(
      isDevFacingText(
        'مخطط الرابط المخصص: sadiqalmuslim يدعم الآن مشاركة الآيات'
      )
    ).toBe(false);
    expect(
      isDevFacingText(
        'بصمة SHA-256 للشهادة: تحقق الآن من داخل التطبيق'
      )
    ).toBe(false);
  });

  test('7b: the exact template lines still drop (both مصحف wordings)', () => {
    expect(
      filterDevBlocks(
        parseBlocks(
          '- مصحف متكامل على الويب: قراءة بالرسم العثماني، تلاوة القراء، تفسير، حفظ، وتتبع الختمة.'
        )
      ).length
    ).toBe(0);
    expect(
      filterDevBlocks(
        parseBlocks(
          '- مصحف متكامل على الويب: قراءة بالرسم العثماني، تلاوة القراء، تفسير، وتتبع الختمة.'
        )
      ).length
    ).toBe(0);
    expect(
      filterDevBlocks(
        parseBlocks(
          '- مخطط الرابط المخصص: sadiqalmuslim (يفتح التطبيق من زر «افتح التطبيق» في المعرض).'
        )
      ).length
    ).toBe(0);
    expect(
      filterDevBlocks(
        parseBlocks(
          '- بصمة SHA-256 للشهادة: 04:A8:D1:6F:F7:6C:60:26:4F:DA:79:9D:22:3F:7B:57:96:3A:8D:85:06:71:26:1C:D8:C4:97:02:EB:34:B8:59'
        )
      ).length
    ).toBe(0);
    // The genuine AW update-check bullets still stay.
    expect(
      filterDevBlocks(
        parseBlocks(
          '- فحص التحديث داخل التطبيق: يفحص وجود إصدار جديد صامتاً عند فتح التطبيق (مرة واحدة في اليوم كحد أقصى)، ويعرض بطاقة «يوجد تحديث جديد» مع زرّي «تحديث» و«لا تذكرني اليوم».'
        )
      )
        .filter((b) => b.kind === 'list')
        .flatMap((b) => (b.kind === 'list' ? b.items : [])).length
    ).toBe(1);
  });

  test('CRLF: parseBlocks treats CRLF exactly like LF (no CRLF defect)', () => {
    const lf = 'مقدمة\n\n- أ\n- ب\n\nفقرة ثانية';
    const crlf = 'مقدمة\r\n\r\n- أ\r\n- ب\r\n\r\nفقرة ثانية';
    expect(parseBlocks(crlf)).toEqual(parseBlocks(lf));
    // A CRLF install paragraph filters exactly like its LF twin.
    const crlfInstall =
      'للتثبيت: حمّل app-release.apk وثبّته على الهاتف.\r\nيفضل إزالة النسخة السابقة أولاً ثم تثبيت هذه النسخة.';
    const lfInstall =
      'للتثبيت: حمّل app-release.apk وثبّته على الهاتف.\nيفضل إزالة النسخة السابقة أولاً ثم تثبيت هذه النسخة.';
    expect(filterDevBlocks(parseBlocks(crlfInstall))).toEqual(
      filterDevBlocks(parseBlocks(lfInstall))
    );
  });

  test('install tail: the «يفضل إزالة…» continuation drops with its paragraph', () => {
    // The old wording is two lines; the filter used to drop only
    // the first and leave the tail visible in 11 bodies.
    expect(
      filterDevBlocks(
        parseBlocks(
          'للتثبيت: حمل app-release.apk وثبته على الهاتف.\n  يفضل إزالة النسخة السابقة أولا ثم تثبيت هذه النسخة.'
        )
      ).length
    ).toBe(0);
    expect(
      filterDevBlocks(
        parseBlocks(
          'للتثبيت: حمّل app-release.apk وثبّته على الهاتف.\r\nيفضل إزالة النسخة السابقة أولاً ثم تثبيت هذه النسخة.'
        )
      ).length
    ).toBe(0);
  });
});

describe('cycle 13 — 471 (AW 467-class bullets without a marker)', () => {
  test('the two live AW bullets drop', () => {
    expect(
      isDevFacingText(
        'حذف اعتماديات ميتة لا يستخدمها التطبيق (Moshi وRetrofit وFirebase AI وAppCheck وDataStore والتنقّل بـ Compose وأذونات Accompanist ومسجّل OkHttp)، فتصغر حزمة التثبيت — والحجم الدقيق يُقاس من بناء النشر التلقائي بعد النشر فقط.'
      )
    ).toBe(true);
    expect(
      isDevFacingText('تحديث أدوات البناء والنشر التلقائي إلى أحدث إصداراتها.')
    ).toBe(true);
  });

  test('471 guards: the v1.0.14 boot-crash fix stays; «أدوات البناء محدثة» stays', () => {
    expect(
      isDevFacingText(
        'إصلاح كراش عند الإقلاع: قاعدة البيانات كانت ترفض الترقية من النسخ السابقة (جدول المهام ينقصه ثلاثة أعمدة)، فكان التطبيق يغلق فور فتحه. هذا الإصدار يرقّي قاعدة البيانات ويحفظ محادثاتك ومهامك.'
      )
    ).toBe(false);
    expect(
      isDevFacingText(
        'تنظيفات داخلية: أدوات البناء محدثة، ونصوص غير مستعملة محذوفة.'
      )
    ).toBe(false);
  });
});

describe('cycle 13 — 472 (English dev bullets)', () => {
  test('the three Vibe v1.0.5 English dev bullets drop', () => {
    expect(
      isEnglishDevText(
        'CI: Robolectric/Maven caching and Firebase emulator-backed unit tests (android.yml, FirestoreEmulatorTestBase.kt)'
      )
    ).toBe(true);
    expect(
      isDevFacingText(
        'Release pipeline: verifies app/google-services.json targets Firebase project gen-lang-client-0258473942 and verifies Firebase resources inside the signed APK'
      )
    ).toBe(true);
    expect(isDevFacingText('Room database schema v21')).toBe(true);
  });

  test('472 guards: the Security fix and the user feature stay', () => {
    // A security fix (removing a hardcoded key seed) is
    // user-relevant even when phrased in dev terms — borderline by
    // design, kept visible.
    expect(
      isDevFacingText(
        'Security: removed the legacy decrypt function and hardcoded key seed from SecurityUtils.kt'
      )
    ).toBe(false);
    expect(
      isDevFacingText(
        'Simulated QA reports are now isolated in a separate list (isSimulatedQaReport); the main crashes list shows real crashes only'
      )
    ).toBe(false);
    // And an English user bullet with no dev marker stays.
    expect(isDevFacingText('Fixed the crash on startup')).toBe(false);
  });
});

describe('cycle 14 — 479 (Sadiq notes, variant V5: literal patterns + ALL earlier bodies)', () => {
  const sadiqNote1 =
    'ملاحظة: دعم Android Auto غير ممكن من تطبيق Capacitor الويب (يحتاج خدمة وسائط أصلية) — لم يُبنَ ولم يُدَّعَ؛ أزرار سماعات البلوتوث تعمل عبر MediaSession.';
  const sadiqNote2 =
    'ملاحظة: أزرار شاشة القفل تعمل ما دام التطبيق يعمل في الخلفية فقط — لا توجد خدمة أمامية (foreground service) تُبقي الصوت بعد إغلاق عملية التطبيق.';
  const v1416Body =
    '• زر «استمع» جديد في صفحة السورة\n• 5 قرّاء جدد — أصبح المجموع 10 قرّاء.';
  const v1415Body = `- ميزة قديمة\n- ${sadiqNote1}\n- ${sadiqNote2}`;

  test('v1.4.17 notes drop when an earlier body (v1.4.15) carries them — skipping v1.4.16', () => {
    const blocks = filterDevBlocks(
      parseBlocks(`- ميزة جديدة\n- ${sadiqNote1}\n- ${sadiqNote2}`)
    );
    const out = dropRepeatedFromPreviousVersion(blocks, [
      v1416Body,
      v1415Body,
    ]);
    expect(out).toEqual([{ kind: 'list', items: ['ميزة جديدة'] }]);
  });

  test('v1.4.15 notes stay — first occurrence is kept, only repeats drop', () => {
    const blocks = filterDevBlocks(
      parseBlocks(`- ميزة قديمة\n- ${sadiqNote1}\n- ${sadiqNote2}`)
    );
    const out = dropRepeatedFromPreviousVersion(blocks, [
      '- إصدار أقدم بلا الملاحظتين',
    ]);
    expect(out).toEqual(blocks);
  });

  test('a repeated MA «توافق تلقائي» bullet stays even against ALL earlier bodies (V1/V2 rejected)', () => {
    // The general rule + all earlier bodies (variant (a)) was measured
    // dropping 89 (V1) / 120 (V2) bullets on rel14 — including this
    // line from 26 MA rows. The Sadiq rule is pattern-gated, so a
    // repeated non-Sadiq bullet never drops, however many earlier
    // bodies carry it.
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

  test('a preservation bullet matching ANY earlier body drops (unified all-earlier comparison)', () => {
    // V3 (preservation + all earlier) measured 0 extra drops on
    // rel14 — the chain is already settled by the immediate previous
    // body. The unified comparison keeps one code path for both
    // rules; a preservation repeat of a non-immediate body drops.
    const prev =
      'الحفاظ الكامل على كل مميزات v1.5.4، بما فيها بنك الأسئلة (1000 سؤال) وبقاء تسجيل الدخول بـ Google داخل تطبيق أندرويد.';
    const curr =
      'الحفاظ الكامل على كل مميزات v1.5.5، بما فيها بنك الأسئلة (1000 سؤال) وبقاء تسجيل الدخول بـ Google داخل تطبيق أندرويد.';
    const blocks = filterDevBlocks(parseBlocks(`- ${curr}\n- ميزة جديدة`));
    const out = dropRepeatedFromPreviousVersion(blocks, [
      '- نص مختلف تماماً',
      `- ${prev}`,
    ]);
    expect(out).toEqual([{ kind: 'list', items: ['ميزة جديدة'] }]);
  });
});

describe('cycle 14 — 475 (generalize 460 ONLY to «تغييرات» / «What\'s new»)', () => {
  test('«تغييرات vX» and «What\'s new in vX» headings are version sections now', () => {
    const body = [
      '## تغييرات v1.0.9',
      '',
      '- ميزة جديدة أ',
      '',
      '## تغييرات v1.0.8',
      '',
      '- ميزة قديمة',
    ].join('\n');
    expect(filterDevBlocks(parseBlocks(body))).toEqual([
      { kind: 'heading', text: 'تغييرات v1.0.9' },
      { kind: 'list', items: ['ميزة جديدة أ'] },
    ]);
    const english = [
      "## What's new in v1.0.9",
      '',
      '- new feature',
      '',
      "## What's new in v1.0.8",
      '',
      '- old feature',
    ].join('\n');
    expect(filterDevBlocks(parseBlocks(english))).toEqual([
      { kind: 'heading', text: "What's new in v1.0.9" },
      { kind: 'list', items: ['new feature'] },
    ]);
  });

  test('bare / app-name headings are NOT version sections (the −24 regression pin)', () => {
    // Generalizing 460 to bare `## vX` or app-name headings was
    // measured dropping 24 genuine bullets in crash-diagnoser
    // v1.0.7/8/9: the title heading ties with «ما الجديد» and
    // first-wins keeps the title-only section. So a body shaped
    // like the live v1.0.9 body keeps everything.
    const body = [
      '# مشخّص الكراش v1.0.9',
      '',
      '## ما الجديد في v1.0.9',
      '',
      '- تشخيص أدق',
      '- مراقبة لا تموت بصمت',
      '',
      '## التثبيت',
      '',
      'حمّل التطبيق وثبّته.',
    ].join('\n');
    expect(filterDevBlocks(parseBlocks(body))).toEqual([
      { kind: 'heading', text: 'مشخّص الكراش v1.0.9' },
      { kind: 'heading', text: 'ما الجديد في v1.0.9' },
      { kind: 'list', items: ['تشخيص أدق', 'مراقبة لا تموت بصمت'] },
      { kind: 'heading', text: 'التثبيت' },
      { kind: 'paragraph', text: 'حمّل التطبيق وثبّته.' },
    ]);
    // A bare `## v1.0.9` heading alone is not a version section
    // either — it must not swallow a following «ما الجديد» section.
    const bare = [
      '## v1.0.9',
      '',
      '## ما الجديد في v1.0.9',
      '',
      '- ميزة',
    ].join('\n');
    expect(dropOlderVersionSections(parseBlocks(bare))).toEqual(
      parseBlocks(bare)
    );
  });

  test('the xdelta3 heading is never a version heading', () => {
    // The trap: `### ⚡ تحديث فائق السرعة عبر xdelta3` carries a
    // digit that looks like a version (it is xdelta's version, not
    // the app's). The word gate (جديد/تغييرات/What's new) is what
    // keeps it out — a "any version number in any heading" rule
    // would misread it.
    const body = [
      '### ⚡ تحديث فائق السرعة عبر xdelta3',
      '',
      '- توفير في الحجم',
      '',
      '## ما الجديد في v1.4.2',
      '',
      '- ميزة جديدة',
    ].join('\n');
    expect(dropOlderVersionSections(parseBlocks(body))).toEqual(
      parseBlocks(body)
    );
  });
});

describe('cycle 14 — 476 (one-line preview: first VISIBLE bullet of an older row)', () => {
  test('firstVisibleBullet returns the first bullet AFTER the filter, not the first raw bullet', () => {
    // The first raw bullet is a dev instruction; the preview must
    // never show it — it shows the first bullet a reader would
    // actually see when expanding the row.
    expect(
      firstVisibleBullet(
        '- نفّذ ترحيلات قاعدة البيانات من SQL Editor\n- ميزة جديدة للمستخدم\n- ميزة أخرى'
      )
    ).toBe('ميزة جديدة للمستخدم');
  });

  test('firstVisibleBullet respects the cross-version drop', () => {
    const sadiqNote =
      'ملاحظة: دعم Android Auto غير ممكن من تطبيق Capacitor الويب (يحتاج خدمة وسائط أصلية) — لم يُبنَ ولم يُدَّعَ؛ أزرار سماعات البلوتوث تعمل عبر MediaSession.';
    const prev =
      '- ميزة قديمة\n- ' + sadiqNote;
    expect(
      firstVisibleBullet(`- ${sadiqNote}\n- ميزة جديدة`, [prev])
    ).toBe('ميزة جديدة');
  });

  test('firstVisibleBullet is null for a dev-only body and for an empty body', () => {
    expect(
      firstVisibleBullet('- نفّذ ترحيلات قاعدة البيانات من SQL Editor')
    ).toBeNull();
    expect(firstVisibleBullet('')).toBeNull();
    expect(firstVisibleBullet('   ')).toBeNull();
  });

  test('firstVisibleBullet skips a leading heading and paragraph to the first list', () => {
    expect(
      firstVisibleBullet('## ما الجديد في v1.0.9\n\nمقدمة قصيرة.\n\n- أول نقطة\n- ثانية')
    ).toBe('أول نقطة');
  });
});

describe('cycle 14 — 477 (AW cleanup bullets: marker + token, 467 architecture)', () => {
  test('the three live AW cleanup bullets drop', () => {
    expect(
      isDevFacingText(
        'حذف إدخالي Firebase غير المستخدَمين من كتالوج الاعتماديات، مع سطر البناء المعلَّق الذي كان يشير إلى أحدهما، فلا يبقى أي اعتماد Firebase في المشروع.'
      )
    ).toBe(true);
    expect(
      isDevFacingText(
        'تنظيف بقايا Firebase من إعدادات البناء: حُذف سطر Firestore المعلَّق وإدخال رمز AppCheck من قائمة التجاهل.'
      )
    ).toBe(true);
    expect(
      isDevFacingText(
        'تثبيت ملف مخطط قاعدة بيانات المكتبة (Room v1) في المستودع، فيبقى تاريخ المخطط مرئياً وقابلاً للمراجعة عند أي تغيير مستقبلي.'
      )
    ).toBe(true);
  });

  test('477 guards: the crash-diagnoser cleanup line stays; markers without tokens stay', () => {
    // crash-diagnoser v1.0.6: «تنظيفات داخلية» is not «تنظيف
    // بقايا», and it carries no Firebase token.
    expect(
      isDevFacingText(
        'تنظيفات داخلية: أدوات البناء محدثة، ونصوص غير مستعملة محذوفة.'
      )
    ).toBe(false);
    // «تثبيت ملف APK» has no «مخطط» after «ملف».
    expect(isDevFacingText('تثبيت ملف APK الجديد من المتجر.')).toBe(false);
    // Each marker needs its token — a marker alone never drops.
    expect(isDevFacingText('حذف إدخال قديم من القائمة.')).toBe(false);
    expect(isDevFacingText('تنظيف بقايا الملفات المؤقتة.')).toBe(false);
    expect(isDevFacingText('تثبيت ملف مخطط جديد للتصميم.')).toBe(false);
  });
});

describe('cycle 14 — 478 (pure unit-test announcements: start-anchored, no colon)', () => {
  test('the four live pure unit-test announcements drop', () => {
    expect(
      isDevFacingText('اختبارات وحدة للمقارنة الرقمية لأرقام الإصدارات.')
    ).toBe(true);
    expect(isDevFacingText('اختبارات وحدة لمحلّل logcat')).toBe(true);
    expect(
      isDevFacingText('اختبارات الوحدة تُشغَّل الآن قبل بناء APK في كل إصدار.')
    ).toBe(true);
    expect(
      isDevFacingText(
        'اختبارات وحدة جديدة للمخطط المحلي والمحللات والأدوات الجديدة (testDebugUnitTest قبل البناء).'
      )
    ).toBe(true);
  });

  test('478 guards: the colon keeps AW v1.0.13; non-initial «اختبارات» stays', () => {
    // AW v1.0.13 enumerates user-visible behaviours after the
    // colon (download from the completion notification, shuffle
    // reset, Phone Master open order) — announced in v1.0.12.
    expect(
      isDevFacingText(
        'اختبارات وحدة حقيقية تثبّت ثلاثة مسارات كانت بلا تغطية: تشغيل التنزيل من إشعار الاكتمال، وتصفير الخلط، وترتيب فتح Phone Master.'
      )
    ).toBe(false);
    // phone-agent v1.0.24 does not START with «اختبارات» — the
    // rule is start-anchored by design, no opportunistic widening.
    expect(
      isDevFacingText(
        'تقوية اختبارات سلة المهملات: إلغاء نطاقات ViewModels قبل إغلاق قاعدة البيانات في الاختبار.'
      )
    ).toBe(false);
    // Any colon in a «اختبارات وحدة» line keeps it.
    expect(isDevFacingText('اختبارات وحدة: تحقق من تسجيل الدخول.')).toBe(
      false
    );
  });
});

describe('cycle 14 — §ج-3/3 boundary items (LEAVE/KEEP, stay-pinned)', () => {
  test('Sibaq scheme line stays — compound bullet with per-version cert wording (6 bodies, not 10)', () => {
    // Verbatim from rel14 (v1.4.1 and v1.0 carry the identical
    // line). It is compound: the first half announces THIS
    // version's signing certificate («بشهادة الإصدار الجديدة» —
    // v1.4 differs: «بشهادة الإصدار», no «الجديدة»), so dropping
    // the whole bullet would erase version-specific content.
    // RESEARCH-13's "10" counted bodies carrying the scheme
    // string, including 4 deep-link `?room=CODE` forms; the exact
    // sentence lives in 6 bodies.
    const scheme =
      'تطبيق أندرويد (com.sibaqalmaalumat.app) موقّع بشهادة الإصدار الجديدة، ويفتح عبر المخطط sibaqalmaalumat:// من زر «افتح التطبيق» في المعرض.';
    const blocks = filterDevBlocks(parseBlocks(`- ${scheme}\n- ميزة أخرى`));
    expect(
      dropRepeatedFromPreviousVersion(blocks, [`- ${scheme}`])
    ).toEqual(blocks);
    // The v1.4 wording (no «الجديدة») is a different bullet and
    // stays on its own merits too.
    const schemeV14 =
      'تطبيق أندرويد (com.sibaqalmaalumat.app) موقّع بشهادة الإصدار، ويفتح عبر المخطط sibaqalmaalumat:// من زر «افتح التطبيق» في المعرض.';
    const blocks14 = filterDevBlocks(parseBlocks(`- ${schemeV14}`));
    expect(
      dropRepeatedFromPreviousVersion(blocks14, [`- ${scheme}`])
    ).toEqual(blocks14);
  });

  test('MA delta trio stays — 27/30 bodies, the trio IS the row (file/size change per version)', () => {
    // Verbatim from rel14 v1.4.2+327 (the `*` bullets with bold
    // labels). The three absent bodies (v1.3.7+322/323/324) are
    // machine preambles with no xdelta section at all — not a
    // differently-worded trio. A future cross-version rule must
    // not empty these rows: there is no fourth bullet in any MA
    // body.
    const delta1 =
      '**ملف الـ Patch التفاضلي:** qabas-1.4.2+327-from-1.4.1+326.delta (5.89 MB)';
    const delta2 =
      '**نسبة توفير البيانات وسرعة التحديث:** توفير **86%** مقارنة بتحميل الـ APK كاملاً!';
    const delta3 =
      '**توافق تلقائي:** يتم تثبيت التحديث وتطبيقه تلقائياً داخل التطبيق لجميع المعماريات (ARM64 / ARMv7 / x86_64).';
    const prevTrio = [
      '**ملف الـ Patch التفاضلي:** qabas-1.4.1+326-from-1.4.0+325.delta (14.78 MB)',
      '**نسبة توفير البيانات وسرعة التحديث:** توفير **67%** مقارنة بتحميل الـ APK كاملاً!',
      delta3,
    ].join('\n* ');
    const blocks = filterDevBlocks(
      parseBlocks(`* ${delta1}\n* ${delta2}\n* ${delta3}`)
    );
    // Even against a previous body carrying the IDENTICAL trio,
    // nothing drops — the Sadiq rule is pattern-gated, and the
    // preservation rule needs the preservation marker.
    expect(
      dropRepeatedFromPreviousVersion(blocks, [
        `* ${delta1}\n* ${delta2}\n* ${delta3}`,
      ])
    ).toEqual(blocks);
    // And against the previous version's trio (different
    // file/size), the same.
    expect(dropRepeatedFromPreviousVersion(blocks, [prevTrio])).toEqual(
      blocks
    );
  });

  test('SHA one-time values stay — Adhan (1 body) and phone-agent cert values (one signing key)', () => {
    // Adhan v1.1.0 is the ONLY body in the frozen corpus carrying
    // these two lines (grep over rel14). The phone-agent cert
    // values repeat across v1.0.3–v1.0.7 because the SIGNING KEY
    // is one — that is their meaning (a trust announcement), not a
    // repeated template; the file SHAs are unique per version.
    const adhan =
      'بصمة الشهادة SHA-256: a2b4c858bcfdebff841104f5ea0669d782a47dee57bff08e8a852176ee5cf9e9 — مطابقة لشهادة v1.0.';
    const adhanBlocks = filterDevBlocks(parseBlocks(`- ${adhan}`));
    expect(
      dropRepeatedFromPreviousVersion(adhanBlocks, [`- ${adhan}`])
    ).toEqual(adhanBlocks);
    const paSha1 = 'SHA-1: f1ced4687985716e5da0b230caa17974bc34e074';
    const paSha256 =
      'SHA-256: 0858983f4c22023098f79f026170b2a8f83cb9e21b14d520ae983d93a97e0bc4';
    const paBlocks = filterDevBlocks(
      parseBlocks(`- ${paSha1}\n- ${paSha256}\n- ميزة`)
    );
    expect(
      dropRepeatedFromPreviousVersion(paBlocks, [
        `- ${paSha1}\n- ${paSha256}`,
      ])
    ).toEqual(paBlocks);
  });
});

describe('cycle 14 — 472 (variant B: label + dev-token)', () => {
  test('the three Vibe v1.0.5 bullets still drop under the narrowed patterns', () => {
    expect(
      isEnglishDevText(
        'CI: Robolectric/Maven caching and Firebase emulator-backed unit tests (android.yml, FirestoreEmulatorTestBase.kt)'
      )
    ).toBe(true);
    expect(
      isEnglishDevText(
        'Release pipeline: verifies app/google-services.json targets Firebase project gen-lang-client-0258473942 and verifies Firebase resources inside the signed APK'
      )
    ).toBe(true);
    expect(isEnglishDevText('Room database schema v21')).toBe(true);
  });

  test('both live `ci:` preamble paragraphs still match (workflow / emulator tokens)', () => {
    // MA v1.3.7+317 and v1.3.7+302. They are also stripped by
    // stripMachinePreamble, so the pin is at the isEnglishDevText
    // level — the pattern itself must still catch them.
    expect(
      isEnglishDevText(
        'ci: fix GOOGLE_WEB_CLIENT_ID indentation breaking workflow YAML'
      )
    ).toBe(true);
    expect(
      isEnglishDevText('ci: remove emulator smoke test from APK build')
    ).toBe(true);
    // And a standalone `ci:` bullet with a dev token drops through
    // the full filter, not just the pattern.
    const blocks = filterDevBlocks(
      parseBlocks('- ci: remove emulator smoke test from APK build\n- ميزة')
    );
    expect(blocks).toEqual([{ kind: 'list', items: ['ميزة'] }]);
  });

  test('variant B: six user-facing probes stay (variant A, label-only, would drop one)', () => {
    // The old patterns dropped the first four of these. Variant A
    // (label-only) still drops the fifth — a label-form line in
    // user wording — which is the same overreach in a narrower
    // shape, so B (label + dev-token) is the decision.
    expect(
      isEnglishDevText('CI: تم إصلاح مشكلة تسجيل الدخول التي أبلغ عنها المستخدمون')
    ).toBe(false);
    expect(isEnglishDevText('CI: تحسينات في سرعة التحديثات')).toBe(false);
    expect(
      isEnglishDevText(
        'The release pipeline now delivers updates faster, with no action needed'
      )
    ).toBe(false);
    expect(
      isEnglishDevText(
        'أصلحنا خطأ في Release pipeline الخاص بالتحديثات فصارت تصلك أسرع'
      )
    ).toBe(false);
    expect(
      isEnglishDevText('Release pipeline: your updates now arrive faster')
    ).toBe(false);
    expect(isEnglishDevText('تحسين CI لجعل التحديثات أسرع')).toBe(false);
  });
});

describe('cycle 14 — 6a (bare-nisba: user-thing stem allowlist, first-person branch only)', () => {
  test('a bare nisba no longer rescues: verb-carrying «ترحيل احتياطي/تلقائي/يدوي» drops', () => {
    // The decisive form carries a verb — bare «ترحيل احتياطي»
    // alone is inert (no dev marker), so the bug only bites with
    // one. Old code rescued all three; the fix drops them.
    expect(hasUserPossessiveThing('قام بترحيل احتياطي لقاعدة البيانات')).toBe(
      false
    );
    expect(isDevFacingText('قام بترحيل احتياطي لقاعدة البيانات')).toBe(
      true
    );
    expect(isDevFacingText('قمنا بترحيل تلقائي لقاعدة البيانات')).toBe(
      true
    );
    expect(isDevFacingText('قام بترحيل يدوي لقاعدة البيانات')).toBe(true);
    // Control: no nisba at all drops under both old and new code.
    expect(isDevFacingText('قام بترحيل لقاعدة البيانات')).toBe(true);
  });

  test('user things on the allowlist still rescue', () => {
    expect(isDevFacingText('قمنا بترحيل ملفاتي من الهاتف القديم')).toBe(
      false
    );
    expect(isDevFacingText('قام بترحيل صورنا إلى الهاتف الجديد')).toBe(
      false
    );
    expect(isDevFacingText('ترحيل بياناتي')).toBe(false);
    expect(isDevFacingText('ترحيل إعداداتي')).toBe(false);
    expect(isDevFacingText('ترحيل محادثاتي')).toBe(false);
    expect(isDevFacingText('ترحيل نسختي الاحتياطية')).toBe(false);
    expect(isDevFacingText('ترحيل قوائمي')).toBe(false);
    expect(hasUserPossessiveThing('ترحيل نغماتي')).toBe(true);
    expect(hasUserPossessiveThing('ترحيل مفضلاتي')).toBe(true);
  });

  test('bare «ترحيل احتياطي» alone stays (no dev marker either way)', () => {
    expect(hasUserPossessiveThing('ترحيل احتياطي')).toBe(false);
    expect(isDevFacingText('ترحيل احتياطي')).toBe(false);
  });

  test('CORRECTION to RESEARCH-14 §3b: «ترحيل تلقائي لقاعدة البيانات» (no verb) drops via the pre-existing context rule', () => {
    // The research table says this "stays under both (no marker)"
    // — but its third column is the OLD isDevFacingText, where the
    // rescue fired first. With the rescue gone, the pre-existing
    // ترحيل-only context rule (DEV_MIGRATION_CONTEXT_PATTERNS, the
    // exact phrase «قاعدة البيانات») is reached and drops it — the
    // same rule that drops the control «ترحيل قاعدة البيانات
    // 22←23». That is the context rule working as designed, not a
    // new false positive; no live bullet is affected either way
    // (probe: live changed = 0).
    expect(isDevFacingText('ترحيل تلقائي لقاعدة البيانات')).toBe(true);
  });
});

describe('cycle 15 — 483 (database schema v 22 gap, follow-up of 472)', () => {
  test('«v 22» with a space drops — the reported gap', () => {
    expect(isDevFacingText('Room database schema v 22')).toBe(true);
    expect(isDevFacingText('database schema v  22')).toBe(true);
    expect(isEnglishDevText('database schema v 22')).toBe(true);
  });

  test('adjacent gaps the probe found also drop: «v.22» and Arabic-Indic digits', () => {
    expect(isDevFacingText('database schema v.22')).toBe(true);
    expect(isDevFacingText('database schema v. 22')).toBe(true);
    expect(isDevFacingText('database schema v ٢٢')).toBe(true);
    expect(isDevFacingText('Database Schema V 23')).toBe(true);
  });

  test('controls: the old form still drops; the spelled-out form stays by design', () => {
    expect(isDevFacingText('Room database schema v21')).toBe(true);
    expect(isDevFacingText('database schema 22')).toBe(true);
    // «database schema version 22» (spelled out) still escapes — BY
    // DESIGN (SPEC-15 §2): zero live occurrences, and widening to
    // `version` is a separate spec decision, not speculated here.
    expect(isDevFacingText('database schema version 22')).toBe(false);
    // No version at all: no false positive.
    expect(isDevFacingText('the user database schema is new')).toBe(false);
  });
});

describe('cycle 15 — 484 (the 31 missing user-thing stems, follow-up of 6a)', () => {
  // 34 → 65 stems (reviewer F1: the old prose said "33 stems"; the
  // code always held 34). Islamic-content stems (آية/سورة/دعاء/حديث/
  // درس) are NOT added — their apps left the showcase in item 482.
  // Each row: [stem, possessive form as it appears after «ترحيل»].
  // The «أغانيي» form is a constructed doubled-ي (RESEARCH-15 §3):
  // what matters is the STEM («أغاني» after stripping one ي).
  const NEW_STEMS: [string, string][] = [
    ['أغنية', 'أغنيتي'],
    ['أغنيات', 'أغنياتي'],
    ['أغاني', 'أغانيي'],
    ['دردشة', 'دردشتي'],
    ['دردشات', 'دردشاتي'],
    ['فيديو', 'فيديوي'],
    ['فيديوهات', 'فيديوهاتي'],
    ['مقطع', 'مقطعي'],
    ['مقاطع', 'مقاطعي'],
    ['تسجيل', 'تسجيلي'],
    ['تسجيلات', 'تسجيلاتي'],
    ['صوت', 'صوتي'],
    ['أصوات', 'أصواتي'],
    ['تنزيل', 'تنزيلي'],
    ['تنزيلات', 'تنزيلاتي'],
    ['مكتبة', 'مكتبتي'],
    ['مكتبات', 'مكتباتي'],
    ['مجلد', 'مجلدي'],
    ['مجلدات', 'مجلداتي'],
    ['ملاحظة', 'ملاحظتي'],
    ['ملاحظات', 'ملاحظاتي'],
    ['تذكير', 'تذكيري'],
    ['تذكيرات', 'تذكيراتي'],
    ['مهمة', 'مهمتي'],
    ['مهام', 'مهامي'],
    ['إشعار', 'إشعاري'],
    ['إشعارات', 'إشعاراتي'],
    ['خلفية', 'خلفيتي'],
    ['خلفيات', 'خلفياتي'],
    ['كتاب', 'كتابي'],
    ['كتب', 'كتبي'],
  ];

  test('all 31 new stems rescue a «قمنا بترحيل X لقاعدة البيانات» bullet', () => {
    expect(NEW_STEMS.length).toBe(31);
    for (const [, possessive] of NEW_STEMS) {
      expect(
        hasUserPossessiveThing(`قمنا بترحيل ${possessive} لقاعدة البيانات`)
      ).toBe(true);
      expect(
        isDevFacingText(`قمنا بترحيل ${possessive} لقاعدة البيانات`)
      ).toBe(false);
    }
  });

  test('the two QA-named pairs stay: أغنياتي / دردشاتي', () => {
    expect(isDevFacingText('قمنا بترحيل أغنياتي لقاعدة البيانات')).toBe(
      false
    );
    expect(isDevFacingText('قمنا بترحيل دردشاتي لقاعدة البيانات')).toBe(
      false
    );
  });

  test('guards still hold: dev «ترحيل» bullets still drop', () => {
    expect(isDevFacingText('قام بترحيل احتياطي لقاعدة البيانات')).toBe(
      true
    );
    expect(isDevFacingText('ترحيل قاعدة البيانات 22←23')).toBe(true);
  });
});

describe('cycle 16 — 486 (the 4 missing user-thing stems: فيلم/مشروع)', () => {
  // 65 → 69 stems. «فيلم»/«أفلام» (AW Player) + «مشروع»/«مشاريع»
  // (Vibe Coding). Same shape as the 484 rows: [stem, possessive
  // form as it appears after «ترحيل»].
  const NEW_STEMS: [string, string][] = [
    ['فيلم', 'فيلمي'],
    ['أفلام', 'أفلامي'],
    ['مشروع', 'مشروعي'],
    ['مشاريع', 'مشاريعي'],
  ];

  test('all 4 new stems rescue a «قمنا بترحيل X لقاعدة البيانات» bullet', () => {
    expect(NEW_STEMS.length).toBe(4);
    for (const [, possessive] of NEW_STEMS) {
      expect(
        hasUserPossessiveThing(`قمنا بترحيل ${possessive} لقاعدة البيانات`)
      ).toBe(true);
      expect(
        isDevFacingText(`قمنا بترحيل ${possessive} لقاعدة البيانات`)
      ).toBe(false);
    }
  });

  test('the two QA-named bullets stay: نقل فيلم / ترحيل مشروع', () => {
    expect(isDevFacingText('قمنا بترحيل فيلمي إلى مكتبة جديدة')).toBe(
      false
    );
    expect(isDevFacingText('قمنا بترحيل مشروعي إلى مساحة العمل')).toBe(
      false
    );
  });

  test('USER_THING_STEMS holds the 4 cycle-16 stems (total now pinned by the 492 test)', () => {
    // SPEC-16 §slice 1 wrote «→ 67», which is wrong arithmetic:
    // 65 + 4 = 69. The set has since grown to 100 (cycle 17, 492),
    // so the TOTAL is pinned by the 492 test below — this test pins
    // only that the four 486 stems are still in the set.
    const source = readFileSync(
      new URL('../src/components/ReleaseNotes.tsx', import.meta.url),
      'utf8'
    );
    const start = source.indexOf('const USER_THING_STEMS = new Set([');
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf(']);', start);
    const block = source.slice(start, end);
    const entries = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith("'") && l.endsWith(','));
    for (const stem of ['فيلم', 'أفلام', 'مشروع', 'مشاريع']) {
      expect(entries).toContain(`'${stem}',`);
    }
  });
});

describe('cycle 17 — 492 (the 31 more user-thing stems)', () => {
  // 69 → 100 stems (RESEARCH-16 §5). Same shape as the 484/486 rows:
  // [stem, possessive form as it appears after «ترحيل»].
  const NEW_STEMS: [string, string][] = [
    // Market (11)
    ['منتج', 'منتجي'],
    ['منتجات', 'منتجاتي'],
    ['طلب', 'طلبي'],
    ['طلبات', 'طلباتي'],
    ['متجر', 'متجري'],
    ['متاجر', 'متاجري'],
    ['دكان', 'دكاني'],
    ['دكاكين', 'دكاكيني'],
    ['عنوان', 'عنواني'],
    ['عناوين', 'عناويني'],
    ['سلة', 'سلتي'],
    // Crash-diagnoser (2)
    ['تقرير', 'تقريري'],
    ['تقارير', 'تقاريري'],
    // Phone-agent (8)
    ['مكالمة', 'مكالمتي'],
    ['مكالمات', 'مكالماتي'],
    ['منبه', 'منبهي'],
    ['منبهات', 'منبهاتي'],
    ['تقويم', 'تقويمي'],
    ['تقاويم', 'تقاويمي'],
    ['اختصار', 'اختصاري'],
    ['اختصارات', 'اختصاراتي'],
    // Vibe (6)
    ['كود', 'كودي'],
    ['أكواد', 'أكوادي'],
    ['صفحة', 'صفحتي'],
    ['صفحات', 'صفحاتي'],
    ['نموذج', 'نموذجي'],
    ['نماذج', 'نماذجي'],
    // AW Player (4)
    ['بودكاست', 'بودكاستي'],
    ['بودكاستات', 'بودكاستاتي'],
    ['قناة', 'قناتي'],
    ['قنوات', 'قنواتي'],
  ];

  test('all 31 new stems rescue a «قمنا بترحيل X لقاعدة البيانات» bullet', () => {
    expect(NEW_STEMS.length).toBe(31);
    for (const [, possessive] of NEW_STEMS) {
      expect(
        hasUserPossessiveThing(`قمنا بترحيل ${possessive} لقاعدة البيانات`)
      ).toBe(true);
      expect(
        isDevFacingText(`قمنا بترحيل ${possessive} لقاعدة البيانات`)
      ).toBe(false);
    }
  });

  test('guards still hold: dev «ترحيل» bullets still drop', () => {
    expect(isDevFacingText('قام بترحيل احتياطي لقاعدة البيانات')).toBe(
      true
    );
    expect(isDevFacingText('ترحيل قاعدة البيانات 22←23')).toBe(true);
  });

  test('deliberately excluded stems are NOT rescued (492)', () => {
    // `عطل/أعطال` — a fault is not a user possession («ترحيل عطلي»
    // is meaningless as user data; crash-log migration is already
    // rescued by `سجل`). `مرور`/`اتصال` as bare stems are far too
    // broad (item 493 — `اتصالي` is a connection adjective, not a
    // possession). All three must still drop.
    expect(hasUserPossessiveThing('قمنا بترحيل عطلي لقاعدة البيانات')).toBe(
      false
    );
    expect(isDevFacingText('قمنا بترحيل عطلي لقاعدة البيانات')).toBe(
      true
    );
    expect(hasUserPossessiveThing('قمنا بترحيل مروري لقاعدة البيانات')).toBe(
      false
    );
    expect(hasUserPossessiveThing('قمنا بترحيل اتصالي لقاعدة البيانات')).toBe(
      false
    );
  });

  test('USER_THING_STEMS holds 100 stems (69 + 31)', () => {
    // The set is not exported, so count its entries at source level
    // (same pinning style as the 485/486 tests).
    const source = readFileSync(
      new URL('../src/components/ReleaseNotes.tsx', import.meta.url),
      'utf8'
    );
    const start = source.indexOf('const USER_THING_STEMS = new Set([');
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf(']);', start);
    const block = source.slice(start, end);
    const entries = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith("'") && l.endsWith(','));
    expect(entries.length).toBe(100);
    for (const stem of NEW_STEMS.map(([s]) => s)) {
      expect(entries).toContain(`'${stem}',`);
    }
    for (const excluded of ['عطل', 'أعطال', 'مرور', 'اتصال']) {
      expect(entries).not.toContain(`'${excluded}',`);
    }
  });
});

describe('cycle 15 — 485 (clamp the 476 preview to two lines)', () => {
  const DETAIL_SOURCE = readFileSync(
    new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
    'utf8'
  );

  test('the preview <p> carries line-clamp-2 (CSS clamp, not truncation)', () => {
    // The preview paragraph is the one rendering previewBullet
    // (AppDetailPage.tsx:1068). Two lines, not one: at 360px a
    // 473-char Arabic bullet is ~6 lines; line-clamp-1 would cut
    // most bullets to a fragment. line-clamp-<number> is a core
    // Tailwind utility in v4.3.3 (verified via Context7) — no
    // plugin, no config change. Precedent in-tree: AppCard.tsx
    // already uses line-clamp-3 on the description.
    expect(
      DETAIL_SOURCE.includes(
        'className="text-sm text-slate-400 leading-relaxed break-words line-clamp-2"'
      )
    ).toBe(true);
  });

  test('firstVisibleBullet still returns the WHOLE bullet (no truncation in the pipeline)', () => {
    // REJECTED alternative: truncating inside firstVisibleBullet
    // would change the shared pipeline's return value and strip
    // text from the DOM (screen readers/copy). The CSS clamp keeps
    // the full text — the pipeline must keep returning it whole.
    const longBullet = 'ميزة جديدة للمستخدم '.repeat(30).trim();
    expect(longBullet.length).toBeGreaterThan(500);
    expect(firstVisibleBullet(`- ${longBullet}\n- ثانية`)).toBe(longBullet);
  });
});
