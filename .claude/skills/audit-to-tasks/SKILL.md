---
name: audit-to-tasks
description: Audit, test hisoboti yoki kamchiliklar ro'yxatini (doc, docx, artifact, matn) MarketHisob uchun bosqichma-bosqich bajariladigan ishga aylantirish. "shu kamchiliklarni hammasini tuzat", "audit bo'yicha qil" deganda ishlating.
---

# Auditdan vazifalarga

## 1. O'qish va ajratish
- Hujjatni to'liq o'qing (Claude Doc / artifact / docx → matn faylga saqlang, masalan `/tmp/audit.txt`).
- Har bandni bir turkumga qo'ying va kodda allaqachon qilinganini tekshiring (grep):
  1. Xavfsizlik va ma'lumot (jurnal, ruxsat, takrorlar, fiskal, smena)
  2. Kassa (POS)
  3. Katalog va ombor
  4. Savdo, moliya, hisobotlar
  5. Dizayn va qurilmalar
  6. Yangi funksiyalar
  7. Ma'lumot tozalash (jonli bazada — alohida ruxsat bilan)
- Foydalanuvchi avval tanlagan qaror bilan zid band bo'lsa (masalan, mobil chegara 900px), qarorni saqlang va hisobotda ayting.

## 2. Ruxsatlarni BIR marta so'rang
Boshida bitta savolda: jonli ma'lumotni o'zgartirish, Cloud Shell/OAuth, push/deploy, tashqi xabar (Telegram).
Javobni kutmasdan kod ishlarini boshlang.

## 3. Bajarish
- Har turkum — bitta vazifa (TaskCreate), bitta commit.
- Har turkumdan keyin: `node scripts/i18n.mjs check`, `npx ng test --watch=false`, `npx ng build`.
- Pulga tegsa — `money-rules`; yangi kolleksiya/maydon — `new-feature-checklist`; matn — `i18n`.
- Katta qayta yozish talab qiladigan bandni (masalan, barcha sahifalar uchun umumiy komponent) majburlab qilmang — "qolgan" ro'yxatiga yozing.

## 4. Yakun
- `ship` skill'i bilan push va deploy; qoidalar o'zgargan bo'lsa — deploy yo'li.
- Hisobot (foydalanuvchi Telegram'ga nusxa olishi uchun kod blokida):
  turkum → qilinganlar; qolganlar va sababi; foydalanuvchidan kutilayotgan ishlar.
