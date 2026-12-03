// Cycle 7 — «ما الجديد» truncates full changelogs to 3 bullets
// (backlog 263). Tests the pure truncation; the toggle itself is a
// one-line state flip in the component.
import { readFileSync } from 'node:fs';
import {
  COMPACT_BULLET_LIMIT,
  filterDevBlocks,
  isDevFacingText,
  parseBlocks,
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
