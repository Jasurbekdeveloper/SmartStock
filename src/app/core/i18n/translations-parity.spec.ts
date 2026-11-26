import uz from '../../../assets/i18n/uz.json';
import uzCyrillic from '../../../assets/i18n/uz-cyrillic.json';
import ru from '../../../assets/i18n/ru.json';
import en from '../../../assets/i18n/en.json';

/** Every text is in all 4 languages (CLAUDE.md: a new text goes into 4 files).
 *  `node scripts/i18n.mjs check` also checks the keys used in templates. */
function keys(obj: object, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([k, v]) => {
    const key = prefix ? `${prefix}.${k}` : k;
    return v && typeof v === 'object' ? keys(v as object, key) : [key];
  });
}

describe('translations', () => {
  const files = { uz, 'uz-cyrillic': uzCyrillic, ru, en } as Record<string, object>;
  const all = new Set(Object.values(files).flatMap((f) => keys(f)));

  for (const [lang, data] of Object.entries(files)) {
    it(`${lang}.json has every key`, () => {
      const own = new Set(keys(data));
      expect([...all].filter((k) => !own.has(k))).toEqual([]);
    });
  }

  it('no empty texts', () => {
    const empty = Object.entries(files).flatMap(([lang, data]) =>
      keys(data).filter((k) => !String(k.split('.').reduce<unknown>((o, p) => (o as Record<string, unknown>)?.[p], data)).trim()).map((k) => `${lang}:${k}`)
    );
    expect(empty).toEqual([]);
  });
});
