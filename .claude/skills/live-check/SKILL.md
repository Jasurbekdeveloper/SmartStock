---
name: live-check
description: MarketHisob o'zgarishini deploydan keyin brauzerda haqiqatan tekshirish (app.markethisob.uz, test do'koni), turli ekran kengliklarida. "tekshir", "sinab ko'r", "ishlayaptimi" deganda yoki "tekshirildi" deyishdan oldin ishlating.
---

# Jonli tekshiruv

## Qoidalar
- Faqat foydalanuvchi bergan TEST do'koni. Haqiqiy do'konlarda ma'lumot o'zgartirilmaydi.
- Parol kiritilmaydi: sessiya chiqib ketgan bo'lsa, foydalanuvchidan kirishni so'rang.
- Brauzer: foydalanuvchining Chrome'i (claude-in-chrome) yoki ichki brauzer — sessiyadagi qaysi bo'lsa.
- Ruxsat dialoglari (Authorise, OAuth, cookie) — foydalanuvchining aniq roziligisiz bosilmaydi.

## Tartib
1. Deploy tugaganini tekshiring (`gh run list -L 1`). Eski versiya ko'rinsa — sahifani yangilang (service worker kesh).
2. O'zgargan sahifani oching, `get_page_text` / `find` bilan matnni o'qing, kerak joyda skrinshot.
3. Kengliklar: telefon 390px, planshet 820px, noutbuk 1366px. Ichki brauzerda `resize_window`; Chrome'da
   `<iframe style="width:390px">` yoki DevTools'siz — sahifani tor oynada oching.
4. Har bir o'zgarish uchun: kutilgan natija ↔ ko'rilgan natija. Konsol xatolari: `read_console_messages` (pattern bilan).
5. Ma'lumot yaratgan bo'lsangiz (test sotuv, mahsulot) — oxirida ro'yxatini bering yoki tozalang.

## Hisobot
| O'zgarish | Kenglik | Natija |
|---|---|---|
Ko'rilmagan narsani "ishlaydi" demang — "tekshirilmadi: sabab" deb yozing.
Kattaroq UI o'zgarishlarida `ui-verifier` agentini chaqirish mumkin.
