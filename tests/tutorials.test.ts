// Launch item 8 — tutorials page content (SPEC-LAUNCH-ITEM8.md).
// RED: src/lib/tutorials.ts does not exist yet, and parseReadmeMarkdown
// does not extract the user-facing «للمشتري» / «المتطلبات» / «كيفية»
// sections.
import { buildTutorialSections } from '../src/lib/tutorials';
import { parseReadmeMarkdown } from '../src/services/readme';
import type {
  AppDefinition,
  ParsedReadme,
  ReadmesMap,
} from '../src/types/app';

function makeApp(repo: string, name: string): AppDefinition {
  return {
    repo,
    name,
    category: 'أدوات',
    iconId: 'phone-agent',
  };
}

function makeReadme(overrides: Partial<ParsedReadme>): ParsedReadme {
  return {
    exists: true,
    rawMarkdown: '',
    description: 'وصف التطبيق.',
    shortDescription: 'وصف التطبيق.',
    features: [],
    installUsageMarkdown: null,
    htmlUrl: 'https://example.invalid/readme',
    ...overrides,
  };
}

function makeReadmesMap(
  entries: Record<string, ParsedReadme | null>
): ReadmesMap {
  const map: ReadmesMap = {};
  for (const [repo, readme] of Object.entries(entries)) {
    map[repo] = readme
      ? {
          status: 'ready',
          exists: true,
          readme,
          errorReason: null,
          errorMessage: null,
        }
      : {
          status: 'not_found',
          exists: false,
          readme: null,
          errorReason: null,
          errorMessage: null,
        };
  }
  return map;
}

describe('buildTutorialSections', () => {
  test('an app with description + features + steps is complete (no gap)', () => {
    const app = makeApp('sibaq-al-maalumat', 'سباق المعلومات');
    const sections = buildTutorialSections(
      [app],
      makeReadmesMap({
        'sibaq-al-maalumat': makeReadme({
          description: 'لعبة أسئلة إسلامية.',
          features: ['سباق ١٠ أسئلة', 'تحدٍّ يومي'],
          installUsageMarkdown: '### التثبيت\n1. حمّل ملف APK.',
        }),
      })
    );
    expect(sections).toHaveLength(1);
    expect(sections[0].app).toBe(app);
    expect(sections[0].description).toBe('لعبة أسئلة إسلامية.');
    expect(sections[0].features).toEqual(['سباق ١٠ أسئلة', 'تحدٍّ يومي']);
    expect(sections[0].stepsMarkdown).toContain('حمّل ملف APK');
    expect(sections[0].gap).toBeNull();
  });

  test('an app with a README but no steps reports the gap instead of inventing steps', () => {
    const app = makeApp('-Vibe-coding', 'فيب كودينغ');
    const sections = buildTutorialSections(
      [app],
      makeReadmesMap({
        '-Vibe-coding': makeReadme({
          description: 'أداة تحليل أعطال للمطورين.',
          features: ['مراقبة الأعطال'],
          installUsageMarkdown: null,
        }),
      })
    );
    expect(sections[0].gap).toBe('no-steps');
    expect(sections[0].stepsMarkdown).toBeNull();
    // The confirmed content is still shown.
    expect(sections[0].description).toBe('أداة تحليل أعطال للمطورين.');
    expect(sections[0].features).toEqual(['مراقبة الأعطال']);
  });

  test('an app with no README at all reports the gap with nothing invented', () => {
    const app = makeApp('family-games', 'تحدي العائلة');
    const sections = buildTutorialSections(
      [app],
      makeReadmesMap({ 'family-games': null })
    );
    expect(sections[0].gap).toBe('no-readme');
    expect(sections[0].description).toBeNull();
    expect(sections[0].features).toEqual([]);
    expect(sections[0].stepsMarkdown).toBeNull();
  });

  test('sections follow catalog order', () => {
    const a = makeApp('phone-agent', 'وكيل الهاتف');
    const b = makeApp('-AW', 'AW');
    const sections = buildTutorialSections(
      [a, b],
      makeReadmesMap({
        'phone-agent': makeReadme({}),
        '-AW': makeReadme({}),
      })
    );
    expect(sections.map((s) => s.app.repo)).toEqual(['phone-agent', '-AW']);
  });
});

describe('parseReadmeMarkdown — user-facing usage sections (launch item 8)', () => {
  test('«للمشتري» steps are extracted as install/usage content', () => {
    const parsed = parseReadmeMarkdown(
      [
        '# سوق قرية أبو جرين',
        '',
        'سوق محلي رقمي لقرية أبو جرين.',
        '',
        '## للمشتري',
        '',
        '1. افتح التطبيق واكتب اسم المنتج في شريط البحث.',
        '2. قارن الأسعار والمسافات، واختر الدكان الأنسب.',
        '3. اتصل بالدكان أو احجز عبر واتساب.',
        '',
      ].join('\n'),
      'https://example.invalid/readme'
    );
    expect(parsed.installUsageMarkdown).toContain('افتح التطبيق');
    expect(parsed.installUsageMarkdown).toContain('قارن الأسعار');
  });

  test('«المتطلبات» (Shizuku) and «كيفية الاستخدام» are extracted', () => {
    const parsed = parseReadmeMarkdown(
      [
        '# مشخّص الكراش',
        '',
        'تطبيق يراقب أعطال التطبيقات.',
        '',
        '## المتطلبات',
        '',
        '- تطبيق Shizuku مثبّت على الهاتف ومشغّل عبر التصحيح اللاسلكي.',
        '',
        '## كيفية الاستخدام',
        '',
        '1. ثبّت التطبيق وامنحه إذن الوصول إلى ملفات الوسائط.',
        '2. استورد مجلداً كاملاً لإنشاء قائمة تشغيل.',
        '',
      ].join('\n'),
      'https://example.invalid/readme'
    );
    expect(parsed.installUsageMarkdown).toContain('Shizuku');
    expect(parsed.installUsageMarkdown).toContain('ثبّت التطبيق');
  });

  test('a developer-only install section is still fully excluded', () => {
    const parsed = parseReadmeMarkdown(
      [
        '# فيب كودينغ',
        '',
        'أداة تحليل أعطال للمطورين.',
        '',
        '## التثبيت والاستخدام',
        '',
        '### للمطوّر (التشغيل من المصدر)',
        '',
        '```bash',
        'git clone https://github.com/Ali-awwww/-Vibe-coding.git',
        'gradle assembleDebug',
        '```',
        '',
      ].join('\n'),
      'https://example.invalid/readme'
    );
    expect(parsed.installUsageMarkdown).toBeNull();
  });

  test('a local-only install section stays excluded while the APK steps stay', () => {
    const parsed = parseReadmeMarkdown(
      [
        '# مشغل الوسائط',
        '',
        'مشغل فيديو وموسيقى دون اتصال.',
        '',
        '## التثبيت',
        '',
        '### تحميل ملف APK الجاهز',
        '',
        '1. توجه إلى صفحة الإصدارات وحمّل ملف APK.',
        '',
        '### البناء المحلي',
        '',
        '```bash',
        'git clone https://github.com/Ali-awwww/-AW.git',
        './gradlew assembleDebug',
        '```',
        '',
      ].join('\n'),
      'https://example.invalid/readme'
    );
    expect(parsed.installUsageMarkdown).toContain('حمّل ملف APK');
    expect(parsed.installUsageMarkdown).not.toContain('gradlew');
    expect(parsed.installUsageMarkdown).not.toContain('git clone');
  });
});
