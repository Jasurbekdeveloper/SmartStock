---
name: i18n
description: MarketHisob'ga yangi matn (tarjima kaliti) qo'shish yoki o'zgartirish — uz, uz-cyrillic, ru, en fayllariga birdaniga. Shablonga yangi '…' | translate yozganda, xabar, tugma yoki sarlavha qo'shganda ishlating.
---

# Tarjimalar

Fayllar: `src/assets/i18n/{uz,uz-cyrillic,ru,en}.json`. Har bir kalit 4 tasida ham bo'lishi shart —
CI (`node scripts/i18n.mjs check`) va `translations-parity.spec.ts` buni tekshiradi.

## Qo'shish

Bitta kalit:
```bash
node scripts/i18n.mjs set pos.savingSale "Sotuv saqlanmoqda…" "Сотув сақланмоқда…" "Сохраняем продажу…" "Saving the sale…"
```

Ko'p kalit — vaqtinchalik JSON fayl (repoga qo'shmang):
```json
{ "reorder.title": { "uz": "Buyurtma ro'yxati", "uz-cyrillic": "Буюртма рўйхати", "ru": "Список заказа", "en": "Reorder list" } }
```
```bash
node scripts/i18n.mjs add /tmp/keys.json
```

Bor kalitni almashtirish — `--force`. Ko'rish — `node scripts/i18n.mjs get pos.discount`.
Fayllarni qo'lda tahrirlamang: skript formatni (2 bo'sh joy, LF, Unicode) saqlaydi.

## Qoidalar

- Avval bor kalitni qidiring (`grep -n '"Chegirma"' src/assets/i18n/uz.json`) — takror qo'shmang.
- Kalit bo'limi sahifaga mos: `pos.*`, `stock.*`, `debts.*`, `settings.*`, `common.*` (umumiy so'zlar).
- Lotin o'zbekcha: o'zbek apostrofi `'` (o', g'), kirill: ў, қ, ғ, ҳ. Ruscha — rasmiy "Вы" emas, qisqa interfeys uslubi.
- Parametr: `{{code}}` — 4 tilda ham bir xil nom.
- Pul so'zlari: "so'm" (kirill "сўм"); "Online" to'lov eski `pos.card` kalitida.
- Shablonda dinamik kalit (`'returns.reasons.' + code`) bo'lsa, ro'yxatdagi HAR bir qiymat uchun kalit qo'shing.

## Tekshirish

```bash
node scripts/i18n.mjs check
```
