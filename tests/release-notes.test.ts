// Cycle 7 — «ما الجديد» truncates full changelogs to 3 bullets
// (backlog 263). Tests the pure truncation; the toggle itself is a
// one-line state flip in the component.
import { readFileSync } from 'node:fs';
import {
  COMPACT_BULLET_LIMIT,
  filterDevBlocks,
  isDevFacingText,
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
    // instruction. After the fix ALL 11 bullets survive.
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
    expect(bullets.length).toBe(11);
    expect(
      bullets.some((b) => b.includes('ترحيل يحفظ مكتبتك'))
    ).toBe(true);
    expect(JSON.stringify(filtered).includes('ترحيل')).toBe(true);
  });

  test('Sibaq v1.5.15 live body: the SQL bullet is filtered by design, not by truncation luck', () => {
    // Verbatim body from the live /api/latest snapshot (2026-12-03):
    // the SQL instruction is bullet 5 of 6, so cycle-7 truncation hid
    // it in compact mode only by luck — full mode showed it verbatim.
    // The filter must remove it from the parsed blocks themselves, so
    // NEITHER mode can show it, and the remaining 5 bullets are the
    // truncation budget (3 visible + 2 hidden), not 6.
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
    // 5 user bullets remain (the SQL one is gone, not truncated).
    const bullets = filtered
      .filter((b) => b.kind === 'list')
      .flatMap((b) => (b.kind === 'list' ? b.items : []));
    expect(bullets.length).toBe(5);
    // And compact truncation now budgets over the 5, not 6.
    const truncation = truncateCompactBlocks(filtered);
    expect(truncation.totalBullets).toBe(5);
    expect(truncation.hiddenBullets).toBe(2);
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
    // The dual «-تا» is not in either group (shared gap).
    expect(isDevFacingText('قمتا بترحيل الملفات')).toBe(false);
    expect(isDevFacingText('رحلتا قاعدة البيانات')).toBe(false);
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
    // Documented limit: «update» is NOT a marker verb (it would also
    // match user text such as «the migration update is ready»), so
    // «Update the database schema before release» still leaks — zero
    // live occurrences (see BUILD-10).
    expect(isDevFacingText('Update the database schema before release')).toBe(
      false
    );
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
