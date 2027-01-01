# CLAUDE.md – Familien-Dashboard

Diese Datei beschreibt Ziel, Architektur und Regeln des Projekts für Claude Code.
Projektsprache (UI, Doku, Commit-Messages) ist **Deutsch**; Code-Bezeichner auf Englisch.

## Ziel

Ein Familien-Dashboard, das **lokal zuhause** läuft und im Heimnetz von allen Geräten
abrufbar ist: iPhone, iPad, Wand-Tablet, PC, Smart-TV und sonstige IoT-Geräte.
Es zeigt auf einen Blick, was für die Familie heute und in den nächsten Tagen wichtig ist.

## Funktionen (Module)

Jede Kachel ist ein eigenes Modul mit eigener Datenquelle. Fällt eine Quelle aus,
zeigt nur diese Kachel einen Fehler, das restliche Dashboard läuft weiter.

| Modul | Datenquelle | Hinweise |
|---|---|---|
| Termine | TimeTree (nur lesen) | **Kein eigener Kalender** – Termine kommen ausschließlich aus TimeTree. Offizielle API seit 12/2023 eingestellt; daher interne Web-API von TimeTree mit Login (E-Mail/Passwort aus `.env`), wie in TimeTree-Exporter. Austauschbarer Adapter (Fallback später ICS/CalDAV möglich). |
| Einkaufsliste | Bring! | **Keine eigene Liste** – alles geht direkt in Bring!. Inoffizielle API der Bring!-App (wie `bring-api`, Basis der Home-Assistant-Integration), Login aus `.env`. Anzeigen, abhaken und hinzufügen; im Dashboard-Verlauf steht, wer es war. |
| Schule | Schulmanager Online (nur lesen) | Hausaufgaben der Kinder (`classbook/get-homework`, letzte 7 Tage) und angekündigte Schulaufgaben/Tests (`exams/get-exams`, nächste 60 Tage; Abschnitt entfällt, wenn die Schule den Bereich nicht nutzt). Inoffizielle Web-API wie in den HA-Integrationen „Schulmanager-homeassistant“/„schulmanager-online-hass“: `POST /api/login` → JWT, `POST /api/calls`. Eltern-Login aus `.env`, ohne Zwei-Faktor. Kinder per `SCHULMANAGER_STUDENT` filtern. Abruf alle 30 min. |
| To-Dos | eigene Datenbank (SQLite) | Direkt im Dashboard bearbeitbar, von jedem Gerät; Zuweisung an Familienmitglieder, Fälligkeit mit optionaler Uhrzeit (aus = ganztägig), erledigt-Status. Erinnerungen pro To-Do: 1 Tag/6 Std./1 Std./10 Min. vorher, ganztägig 1 Tag vorher/am Tag um 9 Uhr (`todo_reminder_log`). |
| PV-Anlage & Speicher | Fronius Solar API v1 (lokal) | `GetPowerFlowRealtimeData.fcgi` alle 10 s. **Im Mittelpunkt vier große Livewerte:** Erzeugung, Akku-Ladestand (lädt/entlädt), Hausverbrauch, Einspeisung bzw. Netzbezug. Klein darunter: heute erzeugt/eingespeist, Autarkie (selbst aufsummiert, da Gen24 kein E_Day liefert). Kein Verlaufsdiagramm, keine Kosten. |
| E-Auto Ladestand | noch offen (Auto bestellt) | **Kommt, sobald das Auto da ist** (Entscheidung der Familie). Dann Adapter je nach Auto/Wallbox, z. B. über evcc. |
| Geburtstage | eigene Datenbank | Bewusst eigene Liste (Entscheidung der Familie), nicht aus TimeTree. Nächste Geburtstage mit Alter und „in X Tagen“. |
| Wetter | Open-Meteo (kein API-Key) | Aktuell, stündlich, 5-Tage-Vorschau. Standort per `.env`. |
| Countdowns | eigene Datenbank | Tage bis Urlaub oder anderen Terminen, zählt täglich runter. |
| Spruch des Tages | lokale JSON-Liste | Witz, Spruch oder Familienmotto, pro Tag gleich (deterministisch nach Datum), familienfreundlich. |
| Müllabfuhr | ICS-URL/Datei der Gemeinde | Welche Tonne als Nächstes rausmuss, Hervorhebung am Vorabend. |
| Strom-Hinweis | Fronius-Livewerte | Kein dynamischer Tarif (Festpreis), Kosten/Ersparnis sind der Familie nicht wichtig → keine Preise. Nur ein kurzer Hinweis bei viel PV-Überschuss („guter Zeitpunkt für Wäsche“). Zwei Tarife (Hausstrom + Wärmepumpe) in **Kaskadenschaltung**, WP hat eigenen Zähler, aber keinen Fronius-Smartmeter → Hausverbrauch enthält die Wärmepumpe. |
| Fotos | Fotoordner auf der **Synology**, auf Unraid per Unassigned Devices (SMB/NFS) eingebunden → `/photos` (nur lesend) | Diashow **„An diesem Tag“**: Fotos vom heutigen Kalendertag aus den Vorjahren („Heute vor 3 Jahren · Album“), gibt es keine → Zufallsauswahl aus dem ganzen Ordner (keine Ausweichsuche über Nachbartage, Entscheidung der Familie). 12 s, Überblenden, Vollbild. Album = Ordnername, Aufnahmetag aus EXIF (sonst Dateidatum), `@eaDir` wird übersprungen; HEIC (iPhone) wird über die JPEG-Vorschau der Synology `@eaDir/<Datei>/SYNOPHOTO_THUMB_XL.jpg` gezeigt, ohne Vorschau übersprungen. Kachel unsichtbar, solange kein Ordner eingebunden ist. Amazon Photos nicht (keine offene Schnittstelle). |
| Türklingel („Haustür“) | 2N IP Verso, HTTP-API im Heimnetz (`DOORBELL_HOST/USER/PASSWORD`; Gold-Lizenz vorhanden) | Lauscht dauerhaft per `/api/log/subscribe` + Long-Polling `/api/log/pull` (wie die HA-Integration „ha-2N-intercom“) auf `KeyPressed` (Ruftasten `%1`…), ausgehenden `CallStateChanged` = ringing bzw. `CallSessionStateChanged` (neuere Firmware); mehrfach innerhalb 30 s = einmal. Dann sofort ein Bild: mit eigener Kamera (`DOORBELL_CAMERA_HOST/USER/PASSWORD`, Reolink `cgi-bin/api.cgi?cmd=Snap`, erst http dann https; andere Marken per vollständiger Bild-URL), sonst `/api/camera/snapshot` der Klingel (größte Auflösung bis 1280 px aus `camera/caps`), Bild unter `/data/doorbell/<id>.jpg`, Tabelle `doorbell_rings` (letzte 50). Anmeldung Digest oder Basic, https ohne Zertifikatsprüfung (selbst ausgestellt). Kachel zeigt letztes Bild + frühere Besuche, unsichtbar ohne Zugang. Erinnerung „Türklingel“ (ohne Uhrzeit) schickt das Bild per ntfy-Anhang (PUT, Priorität hoch), ohne Bild als normale Nachricht. Die 4 weiteren Kameras: noch offen (Marke klären). |
| Zuhause (eigene Seite 🏠) | Shellys im Heimnetz (Gen1 REST, Gen2+ RPC per GET; Anmeldung Basic bzw. Digest SHA-256 mit `SHELLY_PASSWORD`) | **Keine Kachel**, eigene Seite `#/zuhause` (Wunsch: Übersicht bleibt aufgeräumt). Geräte pflegen Admins im Dashboard (`home_devices`): Schalter/Steckdose, Leinwand (Shelly im Rollladen-Modus: hoch/stopp/runter; optionale Lieblingsposition `cover_position` in %, dann fährt „▼“ per `Cover.GoToPosition` bzw. `go=to_pos` nur bis dorthin), Garagentor (Relais-Impuls 1 s + Reedkontakt an einem Eingang, umkehrbar; Impuls nur, wenn das Tor nicht schon so steht). Schalter mit Bereich (`area`, je eine Karte) und Symbol (`icon` lamp/plug, leuchtet bei „an“); Karten mit einheitlicher grauer Überschrift, Zustand über SVG-Symbole (`HomeIcons.tsx`); Geräteliste aufklappbar („Geräte verwalten“). **Eigene Ansicht** pro Person wie auf der Übersicht („Ansicht anpassen“: Karten sortieren/ausblenden, `users.layout.home`, Schlüssel `device:<id>`, `area:<Name>`, `appliances`). Abfrage alle 5 s. **Sichtbar nur für Eltern und freigegebene Personen** (`users.home_access`, Familie → Person → „🏠 Zuhause“; Modul `visibleTo`, ohne Anmeldung nie). Schalten mit Anmeldung, auch von unterwegs, ohne Sicherheitsabfrage (Entscheidung der Familie), im Verlauf. **Abends schließen:** zur Uhrzeit (Standard 20:00, bis 30 min nachholen) Sensor lesen, offen → Impuls, nach 1 min prüfen, einmal pro Tag (`home_auto_log`), Benachrichtigung „Garagentor“. **Tuya-Steckdosen lokal** (`tuya.ts`: Protokoll 3.3 AES-ECB/CRC, 3.4 Sitzungsschlüssel + HMAC, 3.5 0x6699 AES-GCM, Version wird beim Einrichten erkannt; ein Gerät nach dem anderen, Abfrage höchstens alle 10 s). Geräteschlüssel einmalig aus dem Tuya-Entwicklerprojekt (`tuyacloud.ts`, `TUYA_ACCESS_ID/SECRET/REGION`), gespeichert in `home_devices.tuya_key`, nie im Frontend oder Verlauf; nur gegen nachgebaute Geräte getestet. Code: `server/modules/home/`. |
| Hausgeräte | Home Connect (offizielle Cloud-API von Bosch/Siemens, `HOMECONNECT_CLIENT_ID/SECRET`) | Kachel auf der Übersicht und Karte auf „Zuhause“: **immer alle Geräte**, aus = grau „Aus“ (Wunsch der Familie), sonst Programm, Restzeit/„fertig um“, Fortschritt, Backofen-Temperatur und Zeit (mit Dauer rückwärts, sonst „seit X Min.“ vorwärts, Kurzzeitwecker ⏰); SVG-Symbole (Trommel dreht sich). **Nur lesen** (Scope `IdentifyAppliance Monitor`), keine Fernsteuerung. Anmeldung per OAuth Device Flow (Eltern: „Mit Home Connect verbinden“, Code bestätigen), Tokens in `app_settings` (`homeconnect`), nie im Frontend. Zustand beim Verbinden abfragen, danach nur Ereignis-Strom `/api/homeappliances/events` (Limit 1000 Abrufe/Tag), Neuverbinden mit wachsender Pause. Erinnerungen „Wäsche fertig“ (+ nach 1 h, wenn die Tür zu blieb) und „Backofen“ (vorgeheizt, Zeit abgelaufen). Nur gegen nachgebauten Server getestet. Code: `server/modules/appliances/`. |
| Familien-Pinnwand | eigene Datenbank | Kurze Notizen/Nachrichten aneinander, mit Autor und Ablaufdatum. |
| Erinnerungen | ntfy (App, `NTFY_URL`, Standard ntfy.sh) | **Wichtigste Funktion für die Familie.** Pro Benutzer eigener geheimer Kanal und eigene Regeln (Benutzermenü → „Benachrichtigungen“): Müll am Vorabend, Geburtstage am Morgen, Termine des Tages, eigene fällige To-Dos, jeweils mit Uhrzeit. Prüfung jede Minute, höchstens einmal pro Tag (`notification_log`), verpasste bis 3 h nachholen, Fehler → nächste Minute erneut. Zusätzlich (abschaltbar: „Auch über die ntfy-App“) **Web-Push** direkt in die Dashboard-App: eigene Umsetzung ohne Bibliothek (RFC 8291 aes128gcm + VAPID, Schlüssel in `app_settings`), Abos pro Gerät in `push_subscriptions`, an die Sitzung gebunden (Abmelden/Sperren löscht sie), nur bekannte Push-Server (Apple, Google, Mozilla, Microsoft). Braucht HTTPS (Adresse für unterwegs), am iPhone die Home-Bildschirm-App ab iOS 16.4. Service Worker `web/public/sw.js`. Code: `server/notifications/`. |

### Ideen für später
- Feiertage und Schulferien des Bundeslands (z. B. ferien-api.de)
- Pro-Person-Ansicht (Filter auf eigene Termine/To-Dos)
- Wochen-Essensplan, ÖPNV-Abfahrten
- Wärmepumpen-Verbrauch separat anzeigen (bräuchte zweiten Fronius Smart Meter oder IR-Lesekopf am WP-Zähler)

## Architektur

- **Betrieb:** Ein Docker-Container auf dem **Unraid**-Server.
  - Image wird per GitHub Actions gebaut und nach `ghcr.io/widdow88/family-dashboard` veröffentlicht;
    Unraid zieht es von dort (Updates über „Check for Updates“ in Unraid).
  - Ein Unraid-Docker-Template (XML) liegt im Repo, damit Ports, Pfade und Variablen
    in der Unraid-Oberfläche einstellbar sind. `docker-compose.yml` zusätzlich für die Entwicklung.
  - Pfade nach Unraid-Konvention: Daten unter `/mnt/user/appdata/family-dashboard` → `/data`,
    Fotos von der Synology über Unassigned Devices (z. B. `/mnt/remotes/SYNOLOGY_photo/...`) → `/photos` (nur lesend).
  - Rechte: Container läuft als `PUID=99` / `PGID=100` (nobody:users), damit Dateien in appdata passen.
  - Einstellungen kommen als Umgebungsvariablen aus dem Template oder aus `/data/.env`.
- **Backend:** Node.js (TypeScript). Holt Daten aus externen Quellen, cacht sie
  serverseitig (pro Modul eigenes Intervall) und stellt eine JSON-API unter `/api/...` bereit.
  Zugangsdaten bleiben **ausschließlich im Backend**; der Browser sieht nie Tokens/Passwörter.
- **Datenbank:** SQLite für alles, was im Dashboard selbst gepflegt wird
  (To-Dos, Geburtstage, Countdowns, Pinnwand).
- **Frontend:** Web-App / PWA, responsive für iPhone, iPad und große Bildschirme,
  „Zum Home-Bildschirm“ auf iOS möglich. Automatische Aktualisierung ohne Neuladen.
  Hell/Dunkel-Modus. Muss auch auf älteren iPads (Safari) funktionieren.
- **Module:** Jedes Modul = Backend-Adapter (`fetch` + Cache) + Frontend-Kachel.
  Module per Konfiguration aktivierbar/deaktivierbar.
- **Netzwerk:** Im Heimnetz ohne Anmeldung lesbar. Von unterwegs öffentlich über den vorhandenen
  **Nginx Proxy Manager** (DuckDNS, Let's Encrypt, `PUBLIC_URL`); der Dashboard-Port selbst wird nie freigegeben.
  Anfragen über den Proxy (`X-Forwarded-For`/`X-Real-IP`/`Forwarded` oder Host = `PUBLIC_URL`) gelten als „von außen“:
  ohne Sitzung nur `/api/health`, `/api/auth/state`, `/api/remote/redeem`, **keine PIN-Anmeldung, keine Einrichtung**.
  Geräte werden zuhause per Einmal-Code freigeschaltet (8 Zeichen, 10 min, einmalig, nur gehasht gespeichert,
  Fehlversuche begrenzt), Geräteliste mit „Sperren“. Code: `server/auth/remote.ts`.
  Die Sperre prüft die **gefundene Route** (`req.routeOptions.url`), nicht die rohe Adresse (sonst käme `/%61pi/…` vorbei).
  Schutz gegen DNS-Rebinding: nur IP-Adressen, Heimnetz-Namen (ohne Punkt, `.local`, `.lan`, `.fritz.box`, `.home.arpa`),
  `PUBLIC_URL` und `ALLOWED_HOSTS` als Host; sonst 421. Kopfzeilen: CSP (nur eigene Skripte), `X-Frame-Options: DENY`.

## Design & Bedienung

Optik orientiert sich am **Apple-Design (iOS/iPadOS)**; einfache, sinnvolle Bedienung hat Vorrang vor Funktionsfülle.

- **Look:** Systemschrift (`-apple-system`/SF Pro), Kacheln als Karten mit großen Rundungen,
  iOS-Hintergrundgrau bzw. Schwarz im Dunkelmodus, Milchglas (`backdrop-filter`) für Kopfzeile und Blätter,
  iOS-Systemfarben (Blau als Akzent, Grün/Orange/Rot für Status). Emojis als Wetter-/Ereignis-Symbole.
- **Heller Modus:** heller Seitenhintergrund mit **dunklen Kacheln** (Wunsch der Familie); Blätter bleiben hell.
- **Dunkelmodus:** folgt dem Gerät, manuell umschaltbar (⚙︎ pro Gerät).
- **Bedienung:**
  - Wenige, klare Schritte: Eintrag antippen → Blatt fährt von unten hoch → „Sichern“ oder „Löschen“.
  - Hinzufügen über ein „+“ in der Kachel. Wer nicht angemeldet ist, wird dabei zuerst nach der
    Anmeldung gefragt und landet danach direkt wieder im Formular.
  - Anmeldung wie am iPhone: Person antippen, PIN auf großem Ziffernblock eingeben.
  - Tippflächen mindestens 44 × 44 pt; nichts nur per Wischgeste oder Hover erreichbar.
  - Klare deutsche Texte, relative Zeitangaben („heute“, „morgen“, „in 3 Tagen“).
  - Auf Wand-Tablets aus 2–3 m Entfernung lesbar: große Zahlen, wenig Text pro Kachel.
- **Layout:** Raster passt sich an (iPhone 1 Spalte, iPad 2–3, großer Bildschirm 4).
  **Eigene Ansicht pro Benutzer** (Avatar → „Ansicht anpassen“): Reihenfolge per ↑/↓ und Kacheln ausblenden;
  gespeichert beim Benutzer (`users.layout`), folgt ihm auf jedes angemeldete Gerät. Ohne Anmeldung (Wand-Tablet) Standardansicht.
  Neue Module erscheinen hinten.
  Kopfzeile mit Begrüßung, Datum und Uhrzeit.

## Benutzer & Änderungsprotokoll

- **Ansehen ohne Login:** Das Dashboard ist im Heimnetz ohne Anmeldung lesbar (z. B. Wand-Tablet). Von unterwegs nur auf zuhause freigeschalteten Geräten (siehe Netzwerk).
- **Ändern nur angemeldet:** Wer etwas anlegt, ändert, abhakt oder löscht, muss angemeldet sein.
- **Anmeldung:** Familienmitglied antippen + persönliche PIN (4–6 Ziffern, kindgerecht);
  Gerät bleibt angemeldet; die Sitzung verlängert sich bei Nutzung (gleitend, `SESSION_DAYS`, Standard 90 Tage ohne Nutzung), Abmelden jederzeit möglich.
  PINs nur gehasht speichern (`node:crypto` scrypt), Fehlversuche begrenzen (Sperre nach mehreren Fehlversuchen).
- **Rollen:**
  - `admin` (Eltern): Benutzer anlegen/bearbeiten, PINs zurücksetzen, Einstellungen, alles bearbeiten.
  - `member`: Inhalte bearbeiten (To-Dos, Pinnwand, Countdowns, Geburtstage, Einkaufsliste abhaken).
- **Wer hat was geändert:**
  - Jeder Datensatz speichert `created_by`, `created_at`, `updated_by`, `updated_at`;
    die Kacheln zeigen das dezent an (z. B. „von Anna · gestern“).
  - Zusätzlich eine Tabelle `audit_log` (wer, wann, Modul, Aktion, vorher/nachher) mit einer
    Verlaufs-Ansicht im Dashboard.
  - Änderungen an externen Diensten (z. B. Bring abhaken) laufen über ein gemeinsames Konto;
    wer es war, steht deshalb nur in unserem `audit_log`.
- Jedes Familienmitglied hat Name, Farbe und optional Avatar; die Farbe wird bei Zuweisungen
  und Einträgen genutzt.

## Konfiguration & Geheimnisse

- Alle Zugangsdaten und Hosts kommen aus `.env` (wird **nie** committet, steht in `.gitignore`).
- `.env.example` mit allen Variablen (ohne echte Werte) wird gepflegt und committet,
  z. B. `TIMETREE_EMAIL`, `TIMETREE_PASSWORD`, `BRING_EMAIL`, `BRING_PASSWORD`,
  `FRONIUS_HOST`, `SCHULMANAGER_EMAIL`, `SCHULMANAGER_PASSWORD`, `TIBBER_TOKEN`, `WEATHER_LAT`, `WEATHER_LON`, `WASTE_ICS_URL`.
- Keine Zugangsdaten in Code, Logs, Commits oder Fehlermeldungen ans Frontend.

## Projektstruktur & Befehle

```
server/            Node.js-Backend (TypeScript, läuft ohne Build per Type-Stripping)
  core/            Modul-Rahmen (module.ts), Live-Events, Verlauf (audit.ts), CRUD mit Autor (records.ts),
                   Wiederholungen/Zeitzonen (recurrence.ts), ICS-Leser (ics.ts)
  auth/            Benutzer, PIN, Sitzungen, Unterwegs-Zugang (remote.ts)
  db/              SQLite-Migrationen (nur anhängen, nie ändern)
  modules/<id>/    ein Ordner pro Modul; registrieren in modules/index.ts
                   (optional `start(ctx)` für Hintergrund-Verbindungen, Ereignisse über `ctx.bus`)
  notifications/   Erinnerungen per ntfy und Web-Push (Regeln pro Benutzer, Zeitplan, Versand, webpush.ts)
web/src/           Oberfläche (Preact + Vite)
  tiles/           eine Kachel pro Modul; registrieren in App.tsx (TILES)
  components/      iOS-Bausteine: Sheet (per Portal in <body>), Tile, PinPad, Form (Group/Field/Toggle/Segmented)
test/              Vitest; externe APIs nur mit gespeicherten Beispielantworten (test/fixtures)
unraid/            Unraid-Docker-Vorlage
```

- `npm run dev:server` / `npm run dev:web` – Entwicklung (Server 8080, Oberfläche 5173)
- `npm run typecheck && npm test && npm run build` – vor jedem Commit
- Server-Code nutzt nur löschbare TypeScript-Syntax (`erasableSyntaxOnly`): keine Enums,
  keine Parameter-Properties; Importe mit `.ts`-Endung.

### Stand der Etappen
1. ✅ Grundgerüst, Benutzer/PIN, Verlauf, Wetter, Countdowns, Geburtstage, Spruch, Unraid/Docker
2. ✅ To-Dos (Zuweisung, Fälligkeit, Filter pro Gerät), Pinnwand (Farben, Ablaufdatum)
3. ✅ Fronius-Livewerte (Erzeugung, Akku, Haus, Einspeisung), Tageswerte, PV-Überschuss-Hinweis
   ✅ Zusatz: Schule (Schulmanager: Hausaufgaben, Schulaufgaben)
4. ✅ TimeTree (nur lesen, 14 Tage, Serien inkl. Ausnahmen), Bring! (anzeigen/abhaken/hinzufügen, Autor im Verlauf), Müllabfuhr (ICS, Vorabend-Hinweis, kombinierte Termine wie „Restmüll/Biotonne“ werden aufgeteilt)
5. ✅ Nachtmodus (pro Gerät, gedimmte Uhr mit Wetter/Terminen/Müll, Einbrennschutz), Geräte-Einstellungen ohne Login (⚙︎), Fotos-Diashow „An diesem Tag“ aus dem Synology-Fotoordner (sonst Zufall, ohne Ordner unsichtbar)
   ✅ Auf Unraid mit echten Zugängen in Betrieb (12/2026): Wetter, TimeTree, Bring!, Müllabfuhr (Abo-Link Landkreis Nürnberger Land), Schulmanager, Fotos, Fronius
   ✅ Danach: dunkle Kacheln im hellen Modus, gleitende Anmeldung, eigene Ansicht pro Benutzer, früher Neuversuch nach Ladefehlern
   ✅ Erinnerungen aufs Handy per ntfy (Müll, Geburtstage, Termine, To-Dos)
   ✅ To-Dos mit Uhrzeit und eigener Erinnerung (an die zugewiesene Person, sonst an den Ersteller)
   ✅ Türklingel 2N IP Verso: Bild beim Klingeln (Kachel „Haustür“ + ntfy mit Bild)
   ✅ Bild beim Klingeln direkt von der Reolink-Türkamera (externe Kamera in der 2N lief nicht stabil)
   ✅ Zugriff von unterwegs über Nginx Proxy Manager (nur freigeschaltete Geräte) + Mitteilungen direkt in der App (Web-Push)
   ✅ Seite „Zuhause“: Garagentor, Leinwand, Schalter über Shelly; Garagentor schließt abends automatisch
   ✅ Tuya-Steckdosen auf „Zuhause“ (lokal, Schlüssel aus dem Tuya-Entwicklerkonto)
   ✅ Hausgeräte über Home Connect (Waschmaschine, Backofen, Kochfeld; nur anzeigen)
6. ⬜ E-Auto – sobald das Auto da ist

## Arbeitsregeln für Claude

- Neue Datenquellen immer als eigenes Modul mit klar getrenntem Adapter bauen.
- Inoffizielle APIs (TimeTree, Bring, Schulmanager) können jederzeit brechen: Fehler abfangen,
  letzten Cache-Stand mit Zeitstempel anzeigen.
- Externe APIs schonend abfragen (Caching, sinnvolle Intervalle, z. B. PV 10 s, Wetter 15 min, Bring 1 min).
- Abhängigkeiten sparsam halten; keine Cloud-Dienste voraussetzen, die nicht nötig sind.
- Vor dem Commit: Build und Tests laufen lassen, sobald vorhanden.
