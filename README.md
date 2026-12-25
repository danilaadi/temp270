# PSS-270 — APK pentru Android (Capacitor + GitHub Actions)

Acest proiect împachetează aplicația web PSS-270 ca **aplicație Android (APK)**.
APK-ul se construiește singur în **GitHub Actions** (ca la Balkan MIDI) — nu-ți trebuie
Android Studio sau unelte pe calculator.

## Cum obții APK-ul

1. Creează un repository nou pe GitHub (ex. `pss270-apk`).
2. Urcă **tot conținutul acestui folder** în rădăcina repo-ului:
   `package.json`, `capacitor.config.json`, folderul `www/`, folderul `resources/`
   și folderul `.github/`.
   ⚠️ `.github/workflows/build-apk.yml` trebuie să fie exact la calea `.github/workflows/`.
3. Mergi la tab-ul **Actions** → workflow-ul **Build APK** → **Run workflow**
   (sau se pornește singur la fiecare push pe `main`).
4. După ~3–5 minute, deschide rularea → jos la **Artifacts** → descarcă
   **PSS-270-apk** (conține `app-debug.apk`).
5. Copiază APK-ul pe telefon și instalează-l (permite „Instalare din surse necunoscute").

## Actualizare

Când schimb aplicația web, înlocuiești fișierele din `www/` cu cele noi și rulezi iar workflow-ul.

## Note

- APK-ul e „debug" (nesemnat pentru magazin), dar se instalează normal pe telefonul tău.
- Sunetul (AudioWorklet) merge pentru că Capacitor servește conținutul pe schema **https**
  (context securizat), spre deosebire de un fișier local.
- **Web MIDI** în Web-ul nativ (WebView) poate să nu fie expus de Android; dacă vrei MIDI
  sigur, folosește varianta de pe **GitHub Pages** deschisă în Chrome. Dacă în APK nu prinde
  controllerul, spune-mi și caut o soluție (plugin nativ de MIDI).
- Iconul și ecranul de pornire sunt generate din `resources/icon.png` și `resources/splash.png`.
