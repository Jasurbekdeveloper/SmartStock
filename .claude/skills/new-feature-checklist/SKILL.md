---
name: new-feature-checklist
description: MarketHisob'da yangi sahifa, yangi Firestore kolleksiyasi, yangi maydon yoki yangi ruxsat qo'shishdan oldin va keyin ishlatiladigan tekshiruv ro'yxati (do'konlar ajratilishi, qoidalar, indeks, jurnal, rollar, tarjima, mobil ko'rinish).
---

# Yangi funksiya tekshiruv ro'yxati

Rejalashtirayotganda o'qing, tugatgach har bandni belgilab chiqing.

## Ma'lumot (Firestore)
- [ ] Har bir hujjatda `tenantId` bor: yozish `withTenant(data, requireTenantId(auth))`, o'qish `tenantQuery(...)` (`core/services/tenant-data.ts`).
- [ ] Yangi kolleksiya `firestore.rules`ga qo'shildi: `isTenantMember` o'qish, `canPerm(tenantId, '<perm>')` yozish, `tenantId` o'zgartirib bo'lmaydi, `delete` kerak bo'lmasa `false`.
- [ ] Mavjud hujjatga yangi maydon yozilsa — update qoidasi uni ruxsat beradimi (`affectedKeys().hasOnly([...])`)?
- [ ] `where` + `orderBy` so'rovi → `firestore.indexes.json`ga indeks.
- [ ] `undefined` yozilmaydi — `stripUndefined`. Vaqt — `serverTimestamp()`.
- [ ] Bir nechta hujjat birga o'zgarsa — `writeBatch` (atomik), 500 yozuvdan oshmasin.
- [ ] Qoidalar o'zgardi → `rules-reviewer` agenti + `ship` skill'ining 5-bosqichi (avtomatik deploy yo'q).

## Biznes
- [ ] Pul hisobi faqat `core/utils/pos-math.ts` orqali — `money-rules` skill'ini o'qing.
- [ ] Muhim amal (sotuv, qaytarish, narx, ombor, ruxsat) `AuditLogService.logInBatch` bilan jurnalga, `entityName` (nom yoki chek raqami) bilan.
- [ ] Ruxsat: `core/auth/permissions.ts` (`roleCan`), marshrutda `permissionGuard`, sidebar'da ko'rinishi.
- [ ] Do'kon turi bo'yicha yashirish kerakmi (`storeFeatures`)? Obuna (`GRACE_DAYS` ↔ `tenantWritable()`).

## Interfeys
- [ ] Zoneless: async callback'da natija `signal`ga yoziladi; `computed` ichida oddiy field o'qilmaydi.
- [ ] Yangi matnlar 4 tilda — `i18n` skill'i.
- [ ] Ranglar `src/styles.css` tokenlaridan (`--danger`, `--warning`, `--discount`...); Tailwind sinf nomi dinamik yig'ilmaydi; `[class.x]` ichida `[` `]` bo'lmasin — global sinf yarating.
- [ ] Jadval: `mobile-cards` sinfi va har `<td>`da `[attr.data-label]`.
- [ ] Sana `dd.MM.yyyy`, summa `currencyDisplay`, tugmalar sensorli ekranda ≥ 44px.
- [ ] Yuklanish holati (spinner/"Saqlanmoqda…"), xato matni maydon yonida, bo'sh holat (`empty-state`).
- [ ] Yangi marshrut `app.routes.ts`da layout ichida (`**` 404 dan oldin).

## Yakun
- [ ] Unit test (util/hisob uchun albatta), `node scripts/i18n.mjs check`, `npx ng test --watch=false`, `npx ng build`.
- [ ] Brauzerda ko'rish — `live-check` skill'i. Ko'rilmagan bo'lsa "tekshirildi" demang.
