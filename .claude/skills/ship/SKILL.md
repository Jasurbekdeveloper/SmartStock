---
name: ship
description: MarketHisob o'zgarishlarini tekshirib, commit qilib, master'ga push qilish va jonli deployni kuzatish. Foydalanuvchi "push qil", "deploy qil", "chiqar", "saytga chiqar" desa ishlating. Firestore qoidalari o'zgargan bo'lsa ularni deploy qilish yo'lini ham beradi.
---

# Ship: test → build → commit → push → deploy

`master`ga push = jonli sayt (app.markethisob.uz). Foydalanuvchi aniq so'ramaguncha push qilmang.
`npm run release` olib tashlangan — ishlatmang, uning o'rniga shu tartib.

## 1. Tekshiruv (hammasi o'tmaguncha davom etmang)

```bash
node scripts/i18n.mjs check          # 4 ta tarjima fayli bir xil
npx ng test --watch=false            # hamma test
npx ng build                         # budget ogohlantirishidan boshqa xato bo'lmasin
```

Build `fonts.googleapis.com`ga chiqa olmasa (bulutli konteyner), `angular.json`da production
`optimization.fonts: false` qiling — FAQAT lokal, commit qilmang (`git update-index --assume-unchanged angular.json`).

## 2. Commit

- Faqat kerakli fayllarni qo'shing: `git add src firestore.rules ...` — `git add -A` emas.
- `.env`, `src/environments/*` ichidagi parol/token, `.claude/settings.local.json` — hech qachon.
- Xabar o'zbekcha, birinchi qatorda nima o'zgargani, pastda punktlar. Oxirida sessiya bergan
  attribution qatorlarini (Co-Authored-By, Claude-Session) qo'shing.
- Muallif: `git -c user.name="jasurbek_m" -c user.email="jasurbek_m@RTM-074" commit ...`
- Windows'da: `git -c core.autocrlf=true ...`. `.git/*.lock` qolsa — `mv` bilan nomini o'zgartiring.

## 3. Push

```bash
git fetch origin master
git log --oneline HEAD..origin/master   # bo'sh bo'lishi kerak; bo'lmasa rebase qiling
git push origin HEAD:master
```

Lokal kompyuterdan push bloklangan bo'lsa (Cowork): `git bundle create x.bundle origin/master..HEAD`,
bundle'ni push huquqi bor muhitga o'tkazib, o'sha yerdan push qiling.

## 4. Deployni kuzatish

```bash
gh run list -R Jasurbekdeveloper/SmartStock -L 1
gh run watch <id> -R Jasurbekdeveloper/SmartStock --exit-status
```

Workflow: `.github/workflows/firebase-hosting-merge.yml` (i18n check → test → build → `app` hosting).
Muvaffaqiyatsiz bo'lsa — logni o'qing (`gh run view <id> --log-failed`), tuzating, qaytadan push.

## 5. Firestore qoidalari / indekslar

Avtomatik deploy BO'LMAYDI. `git diff <oldingi>..HEAD --stat -- firestore.rules firestore.indexes.json`
bo'sh bo'lmasa, foydalanuvchiga ayting yoki uning ruxsati bilan Cloud Shell'da ishga tushiring:

```bash
rm -rf ~/mh-deploy && git clone -q --depth 1 https://github.com/Jasurbekdeveloper/SmartStock.git ~/mh-deploy && cd ~/mh-deploy && firebase deploy --only firestore:rules,firestore:indexes --project smartstock-d737f
```

Cloud Shell "Authorise" so'rasa — bu Google ruxsati, foydalanuvchining aniq "ha"sisiz bosmang.
Qoidalar o'zgarishini deploydan oldin `rules-reviewer` agentiga tekshirtiring.

## 6. Hisobot

Qisqa: commit hash, deploy holati, qoidalar deploy qilinganmi, brauzerda tekshirilganmi (yo'q bo'lsa — ochiq ayting).
