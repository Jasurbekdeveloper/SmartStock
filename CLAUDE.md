# MarketHisob (repo: SmartStock)

Do'konlar uchun ko'p do'konli (SaaS) POS va ombor tizimi. Foydalanuvchi bilan o'zbek tilida gaplashing.
Brend hamma joyda "MarketHisob". Faqat tashqi tizimlarga bog'langan nomlar eski: Firebase loyiha ID'si `smartstock-d737f` (va undan olingan hosting sayti, `FIREBASE_SERVICE_ACCOUNT_SMARTSTOCK_D737F` secret'i), Telegram bot `hisobla_auth_bot`, GitHub repo nomi `SmartStock`. Ularni kodda o'zgartirmang, bular tashqarida o'zgaradi.

## Stek
Angular 21 (standalone, signals, zone.js'siz), Angular Material, Tailwind v4, Firebase (Auth, Firestore, Hosting), vitest, ngx-translate.

## Buyruqlar
- `npx ng serve` — dev server
- `npx ng test --watch=false` — testlar
- `npx ng build` — build
- `node scripts/i18n.mjs check` — 4 ta tarjima fayli bir xilligi (CI ham tekshiradi); `set`/`add` — kalit qo'shish
- `firebase deploy --only firestore:rules,firestore:indexes` — qoidalar va indekslar (avtomatik deploy bo'lmaydi; Cloud Shell yo'li `ship` skill'ida)

## Ehtiyot bo'ling
- **`master`ga push jonli saytga chiqadi.** `.github/workflows/firebase-hosting-merge.yml` test, build va `app` hosting deployini avtomatik bajaradi. Foydalanuvchi so'ramasa `master`ga push qilmang.
- `npm run release` olib tashlangan: push va deploy — `ship` skill'i orqali.
- Parol va tokenlarni repoga yozmang: `src/environments/environment.ts` GitHub'ga boradi.
- Jonli bazada test qilmang va haqiqiy akkauntga kirmang. Emulator uchun Java kerak. Istisno: foydalanuvchi bergan test do'koni (unda ham parol kiritmang, ruxsat dialoglarini o'zingiz bosmang).
- `pos.component.css` 16 kB chegarasiga yaqin (≈13,6 kB). Yangi POS stillarini `src/styles.css`dagi "POS additions" bo'limiga yozing.

## Papkalar
- `src/app/` — ilova: `pos`, `sales`, `debts`, `stock`, `shifts`, `finance`, `platform` (super admin), `core`, `shared`
- `functions/` — Cloud Functions (Blaze tarifi kerak)
- `worker/` — Cloudflare Worker (saytdan kelgan so'rovlar)
- `website/` — marketing sayti, matnlari `content.json`da
- `fiscal-agent/` — kassa kompyuteridagi fiskal agent (.NET). Soliq provayderlari faqat shu yerda, ilova ularni tanimaydi. Testlari: `dotnet test fiscal-agent/FiscalAgent.slnx`
- `scripts/tenant-migration/` — ko'chirish va super admin yaratish
- Ishga tushirish qadamlari: `SAAS_SETUP.md`

## Kod qoidalari
- **Zoneless:** async callback'da oddiy field'ga yozish ekranni yangilamaydi, `signal` yoki `toSignal` ishlating. `computed` ichida oddiy field o'qimang.
- **Do'konlar ajratilgan:** har bir hujjatda `tenantId` bor. So'rov va yozishda `core/services/tenant-data.ts` (`tenantQuery`, `withTenant`) ishlating. Yangi kolleksiya `firestore.rules`ga ham qo'shiladi.
- **Pul hisobi:** faqat `core/utils/pos-math.ts` orqali, POS'da alohida formula yozmang. Marja — sotish narxiga, ustama — tannarxga nisbatan, ikkalasi QQSsiz narxdan. Batafsil: `money-rules` skill'i.
- **Obuna:** `core/models/saas.ts`dagi `GRACE_DAYS` `firestore.rules`dagi `tenantWritable()` bilan bir xil bo'lishi kerak.
- **Tarjima:** yangi matn 4 ta faylga qo'shiladi: `src/assets/i18n/{uz,uz-cyrillic,ru,en}.json` — `node scripts/i18n.mjs set …` bilan (`i18n` skill'i).
- **Ranglar:** `src/styles.css`dagi tokenlardan foydalaning. Tailwind sinf nomini dinamik yig'mang.
- **CSS:** komponent CSS'dagi `display` Tailwind'ning `hidden`idan kuchli, bunday joyda `!hidden` yozing.
- **Numpad:** `app-numpad` jismoniy klaviaturani o'zi qabul qiladi. Ota komponent klaviaturani o'zi boshqarsa, `[keyboard]="false"` bering.
- **Mavjud `pos.card`/`cardAmount`:** ekranda "Online" deb ko'rsatiladi, moslik uchun nomi o'zgartirilmagan.
- **Sayt matni:** yangi kalit `website/content.json`ga va `website/index.html`dagi zaxira matnga qo'shiladi.

## Skill va agentlar (`.claude/`)
| Qachon | Nima |
|---|---|
| Push / deploy / qoidalarni chiqarish | `ship` skill'i |
| Yangi matn | `i18n` skill'i |
| Yangi sahifa, kolleksiya, maydon, ruxsat | `new-feature-checklist` skill'i |
| Pul, narx, chegirma, QQS, foyda, qarz | `money-rules` skill'i → katta o'zgarishdan keyin `money-reviewer` agenti |
| `firestore.rules` o'zgardi | deploydan oldin `rules-reviewer` agenti |
| Deploydan keyin ko'rish | `live-check` skill'i; katta UI o'zgarishida `ui-verifier` agenti |
| Audit yoki kamchiliklar ro'yxati | `audit-to-tasks` skill'i |

Firebase bo'yicha umumiy skill'lar: `firebase-firestore`, `firestore-rules-creation`, `firebase-security-rules-auditor`, `firebase-auth-basics`, `firebase-hosting-basics`, `firebase-basics`.

## Ishlash tartibi
- O'zgarishdan keyin `node scripts/i18n.mjs check`, test va build ishga tushiring.
- Tasdiqlanmagan narsani "tekshirildi" demang: brauzerda ko'rilmagan bo'lsa, ochiq ayting.
- Bir nechta bosqichli ishda har bosqichdan keyin alohida commit.
