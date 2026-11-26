---
name: money-rules
description: MarketHisob'da pul, narx, chegirma, QQS, tannarx, marja, ustama, foyda, qarz yoki hisobot raqamlariga tegadigan kod yozish yoki tekshirishdan oldin o'qiladigan qoidalar. pos-math, finance, sales, stock, debt fayllarini o'zgartirganda albatta ishlating.
---

# Pul hisobi qoidalari

## Qayerda
- Kassa hisobi: `core/utils/pos-math.ts` (`calculateCheckout`, `resolveDiscount`, `roundMoney`, `toTiyin`). POS'da alohida formula YOZILMAYDI.
- Narx tahlili: `core/utils/price-margin.ts` (`priceMargin`, `breakEvenDiscountPercent`).
- P&L: `core/utils/finance.ts` (`computePnl`). Kirim tannarxi: `core/utils/landed-cost.ts`, `StockService.averageCost`.

## Formulalar (o'zgarmas)
- **Marja** = (sotish − tannarx) / sotish × 100. 100 000 / 80 000 → **20%**.
- **Ustama** = (sotish − tannarx) / tannarx × 100. Xuddi shu misol → **25%**. Ikkalasini aralashtirmang, ekranda nomi bilan yozing.
- **QQS**: narx ichida bo'lsa (`pricesIncludeVat`, standart 12%) do'konniki = narx / (1 + stavka). Marja, ustama, foyda — QQSsiz narxdan. Tushum ham P&L'da QQSsiz.
  100 000 / 80 000, QQS 12% ichida → foyda 9 285,71, marja 10,4%, ustama 11,6%.
- **Chegirma**: narxdan ayiriladi, foyda nolga yaxlitlanmaydi. 25% chegirma, 20% marja, QQS 0 → foyda **−5 000**. Zarar chegarasi = marja %.
- **Tannarx** = faktura narxi + qo'shimcha xarajatlar ulushi (logistika, bojxona, qadoq; qator qiymatiga mutanosib). O'rtacha tortilgan: `averageCost`. Ta'minotchi qarzi faktura summasida qoladi.
- **Sotuv foydasi** sotuv paytidagi `costPrice` snapshot'idan; keyingi narx o'zgarishi eski sotuvlarni o'zgartirmaydi.
- **Qaytarish**: naqd qaytarish (`refundAmount`) va qarzdan kamaytirish (`debtReduction`) alohida; sof jami — `saleNetTotal`.
- Yaxlitlash: so'm 2 xona (`roundMoney`), fiskal — tiyin butun son (`toTiyin`), miqdor 3 xona.

## Ekranda
- Bir xil ko'rsatkich hamma joyda bir xil formula bilan (Statistika marjasi = P&L "Yalpi marja").
- Rang: foyda `--success`, zarar `--danger`, chegirma `--discount` (yashil emas), 0 — neytral.
- Tannarx va foyda faqat `products.viewCost` ruxsati borga ko'rinadi.

## Tekshirish
Har o'zgarishga test: yuqoridagi uchta misol (20/25, −5 000, QQS bilan 10,4) va chegaraviy holatlar
(tannarx 0, miqdor kasr, 100% chegirma). Katta o'zgarishdan keyin `money-reviewer` agentini chaqiring.
