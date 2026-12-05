// Cycle 34 — backlog 493 (RESEARCH-16 §5): two-word user things
// («كلمة مرور», «جهة اتصال») are not rescued by the single-token
// stem allowlist — the possessive falls on the SECOND word
// («مروري»/«اتصالي»), and the bare stems «مرور»/«اتصال» must NOT
// be added (492: «اتصالي» alone is a connectivity adjective, not
// a possession). The fix is a phrase table checked in
// hasUserPossessiveThing: the possessive second word immediately
// preceded by its first word. Second-person forms need nothing:
// «كلمة مرورك» already rescues via the suffix branch (any token
// ending in ـك rescues), so the table lists first-person forms
// only («مروري»/«مرورنا», «اتصالي»/«اتصالنا»).
import { readFileSync } from 'node:fs';
import {
  hasUserPossessiveThing,
  isDevFacingText,
} from '../src/components/ReleaseNotes';

describe('cycle 34 — 493 (two-word user things: كلمة مرور / جهة اتصال)', () => {
  test('the reported bullets stay: first-person possessive on the second word rescues', () => {
    expect(
      hasUserPossessiveThing('قمنا بترحيل كلمة مروري لقاعدة البيانات')
    ).toBe(true);
    expect(
      isDevFacingText('قمنا بترحيل كلمة مروري لقاعدة البيانات')
    ).toBe(false);
    expect(
      hasUserPossessiveThing('قمنا بترحيل جهة اتصالي لقاعدة البيانات')
    ).toBe(true);
    expect(
      isDevFacingText('قمنا بترحيل جهة اتصالي لقاعدة البيانات')
    ).toBe(false);
  });

  test('plural first words rescue too: كلمات مروري / جهات اتصالي', () => {
    expect(
      hasUserPossessiveThing('قمنا بترحيل كلمات مروري لقاعدة البيانات')
    ).toBe(true);
    expect(
      isDevFacingText('قمنا بترحيل كلمات مروري لقاعدة البيانات')
    ).toBe(false);
    expect(
      hasUserPossessiveThing('قمنا بترحيل جهات اتصالي لقاعدة البيانات')
    ).toBe(true);
    expect(
      isDevFacingText('قمنا بترحيل جهات اتصالي لقاعدة البيانات')
    ).toBe(false);
  });

  test('the ـنا forms rescue too: كلمة مرورنا / جهة اتصالنا', () => {
    expect(
      hasUserPossessiveThing('قمنا بترحيل كلمة مرورنا لقاعدة البيانات')
    ).toBe(true);
    expect(
      isDevFacingText('قمنا بترحيل كلمة مرورنا لقاعدة البيانات')
    ).toBe(false);
    expect(
      hasUserPossessiveThing('قمنا بترحيل جهة اتصالنا لقاعدة البيانات')
    ).toBe(true);
    expect(
      isDevFacingText('قمنا بترحيل جهة اتصالنا لقاعدة البيانات')
    ).toBe(false);
  });

  test('control: second-person phrase forms already rescued (suffix branch, no fix needed)', () => {
    expect(
      hasUserPossessiveThing('قمنا بترحيل كلمة مرورك لقاعدة البيانات')
    ).toBe(true);
    expect(
      isDevFacingText('قمنا بترحيل كلمة مرورك لقاعدة البيانات')
    ).toBe(false);
    expect(
      hasUserPossessiveThing('قمنا بترحيل جهة اتصالك لقاعدة البيانات')
    ).toBe(true);
    expect(
      isDevFacingText('قمنا بترحيل جهة اتصالك لقاعدة البيانات')
    ).toBe(false);
  });

  test('guards still hold: bare مروري / اتصالي still drop (492)', () => {
    // The bare second word alone is NOT a rescue — the phrase is
    // what makes it a user thing. «اتصالي» alone is a connectivity
    // adjective, not a possession.
    expect(
      hasUserPossessiveThing('قمنا بترحيل مروري لقاعدة البيانات')
    ).toBe(false);
    expect(isDevFacingText('قمنا بترحيل مروري لقاعدة البيانات')).toBe(
      true
    );
    expect(
      hasUserPossessiveThing('قمنا بترحيل اتصالي لقاعدة البيانات')
    ).toBe(false);
    expect(isDevFacingText('قمنا بترحيل اتصالي لقاعدة البيانات')).toBe(
      true
    );
  });

  test('guards still hold: mismatched pairings do not rescue', () => {
    // The first word must be the phrase's own first word — a
    // crossed pairing («كلمة اتصالي», «جهة مروري») is not a
    // user thing.
    expect(
      hasUserPossessiveThing('قمنا بترحيل كلمة اتصالي لقاعدة البيانات')
    ).toBe(false);
    expect(
      hasUserPossessiveThing('قمنا بترحيل جهة مروري لقاعدة البيانات')
    ).toBe(false);
  });

  test('guards still hold: the phrase must be adjacent', () => {
    // An adjective between the two words breaks the phrase —
    // «كلمة قديمة مروري» is not the compound «كلمة مرور».
    expect(
      hasUserPossessiveThing('قمنا بترحيل كلمة قديمة مروري لقاعدة البيانات')
    ).toBe(false);
    expect(
      hasUserPossessiveThing('قمنا بترحيل جهة قديمة اتصالي لقاعدة البيانات')
    ).toBe(false);
  });

  test('the phrase table holds exactly the two phrases (no scope creep)', () => {
    // The table is not exported, so pin it at source level (same
    // style as the 485/486/492 stem pins). Exactly four first-word
    // keys (singular + plural of each phrase), and the bare stems
    // «مرور»/«اتصال» are still absent from USER_THING_STEMS.
    const source = readFileSync(
      new URL('../src/components/ReleaseNotes.tsx', import.meta.url),
      'utf8'
    );
    const start = source.indexOf('const TWO_WORD_USER_THINGS');
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf(']);', start);
    const block = source.slice(start, end);
    for (const first of ['كلمة', 'كلمات', 'جهة', 'جهات']) {
      expect(block).toContain(`['${first}',`);
    }
    for (const second of ['مروري', 'مرورنا', 'اتصالي', 'اتصالنا']) {
      expect(block).toContain(`'${second}'`);
    }
    const stemsStart = source.indexOf('const USER_THING_STEMS = new Set([');
    expect(stemsStart).toBeGreaterThan(-1);
    const stemsEnd = source.indexOf(']);', stemsStart);
    const stemsBlock = source.slice(stemsStart, stemsEnd);
    for (const excluded of ['مرور', 'اتصال']) {
      expect(stemsBlock).not.toContain(`'${excluded}',`);
    }
  });
});
