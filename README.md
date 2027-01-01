# Familien-Dashboard

Ein Dashboard für die ganze Familie, das zuhause auf dem Unraid-Server läuft und im Heimnetz
von iPhone, iPad, Wand-Tablet und PC abrufbar ist. Optik im Apple-Stil, hell und dunkel.

**Stand (Etappe 4):** Termine aus TimeTree, Einkaufsliste aus Bring!, Müllabfuhr, Wetter, PV-Anlage mit Akku (Fronius),
Hausaufgaben und Schulaufgaben aus Schulmanager, To-Dos, Familien-Pinnwand, Countdowns, Geburtstage, Spruch des Tages,
Familienmitglieder mit PIN, ein Verlauf, der zeigt, wer was geändert hat, und ein Nachtmodus fürs Wand-Tablet.
Optional: Diashow „An diesem Tag“ aus dem Fotoordner. Das E-Auto kommt, sobald es da ist – siehe `CLAUDE.md`.

**Tipp To-Dos:** Der Personen-Filter wird pro Gerät gemerkt. Auf Lenas iPad einmal „Lena“ antippen –
dann sieht sie dort ihre eigenen und die allgemeinen Aufgaben, das Wand-Tablet bleibt auf „Alle“.

## Installation auf Unraid

1. **Vorlage kopieren:** `unraid/family-dashboard.xml` nach
   `/boot/config/plugins/dockerMan/templates-user/my-family-dashboard.xml` legen
   (z. B. über die Freigabe `flash` → `config/plugins/dockerMan/templates-user/`).
2. In Unraid: **Docker → Add Container → Template: family-dashboard** auswählen.
3. Werte prüfen:
   - **Web-Port** (Standard 8080)
   - **Daten:** `/mnt/user/appdata/family-dashboard`
   - **Wetter:** Breiten- und Längengrad des Hauses (z. B. aus Google Maps per Rechtsklick)
4. **Apply.** Danach ist das Dashboard unter `http://<unraid-ip>:8080` erreichbar.

> **Image privat oder öffentlich?** Das Repository ist privat, daher ist auch das Image unter
> `ghcr.io/widdow88/family-dashboard` zunächst privat. Entweder auf GitHub unter
> *Packages → family-dashboard → Package settings* auf „Public“ stellen (enthält keine Zugangsdaten),
> oder in Unraid einmalig mit einem GitHub-Token (Recht `read:packages`) bei `ghcr.io` anmelden.
> Das Symbol in der Unraid-Übersicht lädt nur bei öffentlichem Repository.

**Updates:** Jeder Push auf `main` baut automatisch ein neues Image. In Unraid erscheint dann
„update ready“ – einmal klicken, fertig.

## Erste Schritte

1. Dashboard öffnen – beim ersten Start fragt es nach deinem Namen und einer PIN (4–6 Ziffern).
   Du bist damit Admin (Eltern).
2. Rechts oben auf deinen Avatar → **Familie verwalten** → weitere Familienmitglieder anlegen,
   jeweils mit Farbe, Rolle und PIN.
3. Auf iPhone/iPad in Safari: **Teilen → Zum Home-Bildschirm**. Das Dashboard startet dann wie eine App.

**Ansehen** geht ohne Anmeldung (praktisch fürs Wand-Tablet). **Ändern** geht nur angemeldet;
jeder Eintrag zeigt, wer ihn angelegt oder geändert hat, und unter **Verlauf** steht jede Änderung.

## Einstellungen

**PV-Anlage:** In der Unraid-Vorlage bei „Fronius-Wechselrichter“ die IP-Adresse eintragen. Im
Wechselrichter muss die **Solar API** eingeschaltet sein (Gen24: Weboberfläche → Kommunikation →
Solar API → „Kommunikation über Solar API aktivieren“). Ein Passwort braucht das Dashboard nicht.
Die Tageswerte (heute erzeugt/eingespeist) zählt das Dashboard selbst ab dem Start mit.

**Erinnerungen aufs Handy (ntfy):** Angemeldet oben rechts auf den eigenen Kreis → „Benachrichtigungen“.
1. Die kostenlose App **ntfy** laden (App Store / Google Play), kein Konto nötig.
2. In der App auf „+“ tippen und den im Dashboard angezeigten **Kanal** abonnieren.
3. Im Dashboard „Test-Nachricht senden“ antippen.
4. Einschalten, woran man erinnert werden möchte, jeweils mit Uhrzeit: Müll am Vorabend, Geburtstage,
   Termine des Tages, eigene fällige To-Dos.

Jede Person hat ihren eigenen geheimen Kanal. Die Nachrichten laufen über den öffentlichen Server ntfy.sh
(oder einen eigenen, siehe `NTFY_URL`). Ist der Container zur Uhrzeit gerade neu gestartet, kommt die
Erinnerung bis zu 3 Stunden später noch; jede Erinnerung kommt höchstens einmal am Tag, und nur, wenn es
etwas zu erinnern gibt.

**Erinnerung pro To-Do:** Beim Anlegen oder Bearbeiten eines To-Dos mit Fälligkeit lässt sich eine
**Uhrzeit** einschalten und unter „Erinnerung aufs Handy“ auswählen: 1 Tag, 6 Std., 1 Std. oder
10 Min. vorher (mehrere möglich). Ohne Uhrzeit gilt das To-Do für den ganzen Tag; dann gibt es
„1 Tag vorher“ und „Am Tag“, jeweils um 9 Uhr. Die Nachricht bekommt die zugewiesene Person, bei
„Alle“ die Person, die das To-Do angelegt hat. Sie muss ntfy wie oben eingerichtet haben.

**Türklingel (2N IP Verso):** Klingelt es, macht das Dashboard sofort ein Bild mit der Kamera der
Klingel, zeigt es in der Kachel „Haustür“ (mit den letzten Besuchen) und schickt es allen aufs Handy,
die unter „Benachrichtigungen“ den Schalter „Türklingel“ eingeschaltet haben. Einrichten:
1. In der Weboberfläche der Klingel unter *Dienste → HTTP API* die Dienste **System** und **Kamera**
   (und, falls aufgeführt, **Protokoll/Logging**) einschalten, am besten verschlüsselt mit Digest-Anmeldung.
2. Dort unter *Benutzerkonten* einen eigenen Benutzer anlegen, z. B. `dashboard`, und ihm bei diesen
   Diensten nur **Überwachen** geben (kein „Steuern“ – das Dashboard öffnet keine Türen).
   Fehlen Rechte, steht das in der Kachel.
3. In Unraid `DOORBELL_HOST` (IP der Klingel), `DOORBELL_USER` und `DOORBELL_PASSWORD` eintragen.
4. Optional, wenn die Klingel selbst kein gutes Bild hat (z. B. weil sie eine externe Kamera nur
   unzuverlässig einbindet): Bild direkt von einer Kamera holen. In der **Reolink** unter
   *Einstellungen → System → Benutzer* einen eigenen Benutzer mit der Rolle **Benutzer** anlegen
   (kein Administrator) und unter *Netzwerk → Erweitert → Server- bzw. Port-Einstellungen* (je nach Firmware) **HTTP** oder **HTTPS**
   eingeschaltet lassen. Dann `DOORBELL_CAMERA_HOST` (nur die IP der Kamera), `DOORBELL_CAMERA_USER`
   und `DOORBELL_CAMERA_PASSWORD` eintragen. Andere Marken: als Adresse die vollständige Bild-URL
   (z. B. `http://…/snapshot.jpg`). Die Klingel meldet dann nur noch das Klingeln.

Im Log des Containers steht bei jedem Klingeln, was passiert ist („Türklingel: Ereignis …“,
„Bild von der Kamera“, „Klingel-Nachricht verschickt“ bzw. der Grund, warum nicht).

Die Bilder werden im Datenordner unter `doorbell/` gespeichert (die letzten 50 Besuche). Für die
Nachricht aufs Handy gehen sie über den ntfy-Server (ntfy.sh löscht Anhänge nach wenigen Stunden).

**Zugriff von unterwegs:** Das Dashboard kann über eine öffentliche HTTPS-Adresse erreichbar sein, wie
Frigate – über den vorhandenen **Nginx Proxy Manager** mit DuckDNS. Von außen gibt es **keine
PIN-Anmeldung**: Nur Geräte, die zuhause einmal freigeschaltet wurden, sehen dort etwas.
1. Bei DuckDNS eine eigene Subdomain anlegen (oder eine vorhandene Adresse nutzen), die auf euren
   Anschluss zeigt.
2. Im Nginx Proxy Manager *Hosts → Proxy Hosts → Add Proxy Host*: Domain = diese Adresse,
   Scheme `http`, Forward Hostname/IP = IP des Unraid-Servers, Port = Port des Dashboards (z. B. `8090`),
   **Websockets Support** einschalten. Unter *SSL* ein Let's-Encrypt-Zertifikat anfordern,
   **Force SSL** einschalten.
3. In der Fritz!Box bleibt nur die Weiterleitung von Port 443 auf den Nginx Proxy Manager (wie für
   Frigate). Den Dashboard-Port **nicht** freigeben.
4. In der Unraid-Vorlage bei „Adresse für unterwegs“ (`PUBLIC_URL`) die Adresse eintragen, z. B.
   `https://familie.duckdns.org`, und den Container aktualisieren.
5. **Gerät freischalten:** Zuhause angemeldet oben rechts auf den eigenen Kreis → „📱 Unterwegs-Zugang“.
   - „Dieses Gerät freischalten“ öffnet das Dashboard über die Adresse für unterwegs und schaltet das
     Gerät frei. Am iPhone danach dort *Teilen → Zum Home-Bildschirm*.
   - „Anderes Gerät freischalten“ zeigt einen QR-Code und einen Code (10 Minuten gültig, nur einmal
     nutzbar). Mit der Kamera des anderen Geräts scannen oder dort die Adresse öffnen und den Code eingeben.
   - Darunter stehen alle freigeschalteten Geräte; „Sperren“ nimmt den Zugang sofort weg.

Ein freigeschaltetes Gerät ist mit der Person angemeldet, die es freigeschaltet hat. Zuhause ändert sich
nichts: Das Dashboard bleibt dort ohne Anmeldung lesbar. Fehlversuche beim Code werden begrenzt.

**Namen im Heimnetz:** Das Dashboard antwortet nur unter IP-Adressen, Namen wie `tower`, `tower.local`
oder `tower.fritz.box` und der Adresse für unterwegs. Andere Namen lehnt es ab (Schutz davor, dass eine
fremde Webseite über DNS-Rebinding mitliest). Wer einen eigenen Namen mit Punkt nutzt, trägt ihn bei
„Weitere Namen im Heimnetz“ (`ALLOWED_HOSTS`) ein.

**Mitteilungen direkt in der Dashboard-App:** Unter „Benachrichtigungen“ den Schalter „📱 Mitteilungen in dieser
App“ einschalten. Das geht nur über HTTPS, also über die Adresse für unterwegs. Am iPhone/iPad (ab iOS 16.4)
zusätzlich nur aus der App auf dem **Home-Bildschirm** (nicht in Safari). Jedes Gerät wird einzeln
eingeschaltet; die Mitteilungen kommen dann neben oder statt ntfy („📨 Auch über die ntfy-App“
abschaltbar). Das Klingelbild kommt auch hier mit.

**Zuhause (Garagentor, Leinwand, Schalter):** Oben auf 🏠 tippen. Die Seite steuert **Shellys** direkt im
Heimnetz (Gen1 und Plus/Pro/Gen3 werden selbst erkannt) – auch von unterwegs, denn geschaltet wird vom Server zuhause.
Schalten braucht eine Anmeldung, jeder Tastendruck steht mit Namen im Verlauf. **Sichtbar nur für Eltern** und für
Personen, die unter „Familie“ → Person → **🏠 Zuhause** freigegeben sind; ohne Anmeldung (Wand-Tablet) bleibt sie unsichtbar.
1. Den Shellys in der Fritz!Box eine **feste IP** geben.
2. Als Admin auf der Seite „Zuhause“ → **Gerät hinzufügen**: Name, Art (Schalter, Leinwand, Garagentor), IP,
   dann **Shelly prüfen**.
   - **Leinwand:** Der Shelly (z. B. Plus 2PM) muss in der Shelly-App als **Rollladen** eingestellt (und kalibriert) sein.
     Bei **Lieblingsposition** z. B. `47` eintragen (wie die Favoriten-Position in der Shelly-App, 100 % = ganz oben)
     oder „Aktuelle Position übernehmen“: Dann fährt „▼“ nur bis dorthin statt ganz runter.
   - **Garagentor:** Das Relais gibt einen Impuls wie ein Taster (1 s). Der Tor-Sensor (Reedkontakt) hängt an einem
     Eingang; das Blatt zeigt sofort, ob das Tor laut Sensor offen oder zu ist – stimmt es nicht, „Sensor umgekehrt“.
     „Öffnen“/„Schließen“ geben nur einen Impuls, wenn das Tor nicht schon so steht.
3. **Abends automatisch schließen** (beim Garagentor, Standard 20:00): Ist das Tor zu der Uhrzeit offen, wird es
   geschlossen und nach einer Minute nachgesehen. Wer unter „Benachrichtigungen“ **🚗 Garagentor** einschaltet,
   bekommt Bescheid – auch wenn es sich nicht schließen ließ. Einmal pro Abend; startet der Container gerade neu,
   wird es bis 30 Minuten später nachgeholt.

Schalter und Steckdosen lassen sich in **Bereiche** sortieren (z. B. „Lampen“, „3D-Drucker“, je eine Karte) und
bekommen ein **Symbol**: Lampe (leuchtet gelb, wenn an) oder Steckdose (leuchtet grün). Karten, in denen nur Lampen stehen,
haben oben **„Alle an“** und **„Alle aus“** (nicht bei Steckdosen, damit z. B. kein Druck abbricht). Die Geräteliste zum Einrichten
steht unten unter **„Geräte verwalten“**.

Sind die Shellys in ihrer Weboberfläche mit Passwort geschützt, in Unraid `SHELLY_PASSWORD` eintragen
(alle mit demselben Passwort).

**Tuya-Steckdosen (Smart Life/Tuya-App) lokal schalten:** Geschaltet wird direkt im Heimnetz (Tuya-Protokoll 3.3,
3.4 und 3.5, wird selbst erkannt), ohne Umweg über die Tuya-Cloud. Dafür braucht das Dashboard einmalig den
**Geräteschlüssel** jeder Steckdose, den es aus einem kostenlosen Tuya-Entwicklerkonto holt:
1. Auf [iot.tuya.com](https://iot.tuya.com) ein Konto anlegen → **Cloud → Development → Create Cloud Project**,
   Rechenzentrum **Central Europe Data Center** (passend zum Konto der App).
2. Im Projekt → **Devices → Link App Account → Add App Account**: den QR-Code mit der Tuya- bzw. Smart-Life-App
   scannen (App → Ich → oben rechts Scannen). Danach stehen die Steckdosen in der Geräteliste.
3. Unter **Overview** die **Access ID** und das **Access Secret** in Unraid bei `TUYA_ACCESS_ID` und
   `TUYA_ACCESS_SECRET` eintragen (`TUYA_REGION` = `eu`, solange es Central Europe ist).
4. Den Steckdosen in der Fritz!Box eine **feste IP** geben.
5. „Zuhause“ → **Gerät hinzufügen** → Art „Schalter“ → Gerät **Tuya** → **Tuya-Geräte laden**, Steckdose wählen,
   **🔍 IP automatisch suchen** (sucht im Heimnetz nach offenen Tuya-Ports und probiert den Schlüssel; dauert bis
   zu 30 s) oder die IP selbst eintragen → **Steckdose prüfen** → Sichern.

Die Schlüssel bleiben im Server und gehen nie an den Browser. Die Cloud wird nur beim Einrichten gefragt; läuft
der kostenlose Testzeitraum des Tuya-Projekts ab, schalten die Steckdosen trotzdem weiter. Wird eine Steckdose
in der App neu gekoppelt, ändert sich ihr Schlüssel: dann im Dashboard das Gerät öffnen und erneut sichern.
Tuya-Steckdosen werden alle 10 Sekunden abgefragt (sie vertragen nur wenige Verbindungen gleichzeitig).

**„Zuhause“ anpassen:** Angemeldet unten auf „Zuhause“ → **„Ansicht anpassen“**: Karten mit ↑/↓ sortieren und ausblenden,
genau wie auf der Übersicht. Gilt für die Person auf allen Geräten.

**Hausgeräte (Bosch, Siemens über Home Connect):** Die Kachel „Hausgeräte“ zeigt immer alle Geräte aus der
Home-Connect-App: ausgeschaltet grau, sonst Programm, Restzeit („noch 1:12 h · fertig um 14:35“), beim Backofen
die Temperatur. Steuern lässt sich nichts (Backofen und Kochfeld aus der Ferne wären zu gefährlich).
1. Geräte in der **Home-Connect-App** einrichten (2,4-GHz-WLAN).
2. Auf [developer.home-connect.com](https://developer.home-connect.com) mit demselben Konto registrieren →
   **Register Application**: Application ID beliebig, **OAuth Flow „Device Flow“** (lässt sich später nicht ändern),
   „Home Connect User Account for Testing“ = E-Mail der Home-Connect-App, „Success Redirect“ z. B. die Adresse
   für unterwegs. Bei „Advanced“ alles aus lassen (vor allem „One Time Token Mode“).
3. **Client ID** und **Client Secret** in der Unraid-Vorlage bei „Home Connect“ eintragen.
4. Im Dashboard als Elternteil in der Kachel **„Mit Home Connect verbinden“** antippen (oder „Zuhause“ → „Geräte
   verwalten“), auf „Bei Home Connect bestätigen“ tippen und den Code bestätigen. Neue Anwendungen brauchen
   manchmal bis zu 30 Minuten, bis das klappt.

Der Zustand kommt live über den Ereignis-Strom von Home Connect, abgefragt wird nur beim Verbinden (Home Connect
erlaubt 1000 Abrufe am Tag). Unter „Benachrichtigungen“: **🧺 Wäsche fertig** (und eine Stunde später noch einmal,
wenn die Tür nicht geöffnet wurde) und **🔥 Backofen** (vorgeheizt, Zeit abgelaufen).

**Eigene Ansicht:** Angemeldet oben rechts auf den eigenen Kreis tippen → „Ansicht anpassen“. Dort die
Kacheln mit ↑/↓ sortieren und mit dem Schalter ausblenden. Die Ansicht gilt für diese Person auf allen
Geräten, auf denen sie angemeldet ist; ohne Anmeldung (z. B. Wand-Tablet) gilt die Standardansicht.

**Nachtmodus (pro Gerät):** Auf dem Wand-Tablet oben rechts auf ⚙︎ tippen → „Nachts dimmen“ einschalten
und Uhrzeiten wählen (Standard 22:00–06:30). Nachts zeigt das Tablet dann nur eine gedimmte Uhr mit Wetter,
den nächsten Terminen und dem Müll-Hinweis; Antippen weckt das Dashboard für 2 Minuten. Die Helligkeit des
Bildschirms selbst kann eine Webseite nicht steuern – dafür die Auto-Helligkeit des Tablets nutzen.

**Fotos von der Synology:** Die Diashow zeigt „An diesem Tag“: Fotos, die am heutigen Kalendertag in
den Vorjahren aufgenommen wurden („Heute vor 3 Jahren · Urlaub Gardasee“). Gibt es für heute keine,
zeigt sie eine zufällige Auswahl aus dem ganzen Ordner.
1. Auf der Synology einen Benutzer (z. B. `dashboard`) mit **nur Lesezugriff** auf den Fotoordner anlegen.
2. Auf Unraid das Plugin **Unassigned Devices** (plus „Unassigned Devices Plus“) installieren.
3. Main → Unassigned Devices → **Add Remote SMB/NFS Share**: Synology auswählen, Freigabe (z. B. `photo`)
   mit dem Lese-Benutzer, **Automount** einschalten. Die Freigabe erscheint dann unter `/mnt/remotes/…`.
4. In der Dashboard-Vorlage bei „Fotos“ diesen Pfad eintragen, z. B. `/mnt/remotes/SYNOLOGY_photo/Familie`
   (Zugriffsart „Read Only“, Slave). Container neu starten.

Das Dashboard liest alle Unterordner (Ordnername = Album, Aufnahmetag aus den EXIF-Daten, sonst Dateidatum), überspringt die
Synology-Vorschauordner `@eaDir` und liest alle 30 Minuten neu ein (nach Mitternacht kommen die Fotos des neuen Tages). Angezeigt werden JPG, PNG und WebP.
**HEIC-Fotos vom iPhone** (z. B. per Synology-Photos-App gesichert) zeigt das Dashboard über die JPEG-Vorschau,
die Synology Photos in `@eaDir` anlegt – das klappt auf jedem Gerät. HEIC-Fotos ohne solche Vorschau (Ordner nicht in
Synology Photos) werden übersprungen. Ohne eingebundenen Ordner erscheint keine Fotos-Kachel.

**Termine (TimeTree):** E-Mail und Passwort des TimeTree-Kontos eintragen. Die Kachel zeigt die
nächsten 14 Tage aus allen aktiven Kalendern (oder nur die bei „TimeTree: Kalender“ genannten), nur
lesend – neue Termine weiter in der TimeTree-App anlegen. Geburtstage aus TimeTree werden ausgeblendet,
dafür gibt es die eigene Geburtstags-Kachel.

**Einkaufsliste (Bring!):** E-Mail und Passwort des Bring!-Kontos eintragen. Am besten ein Konto, das die
Familienliste mit allen teilt. Im Dashboard kann man Artikel abhaken und hinzufügen; alles landet direkt in
Bring!. Wer es war, steht im Dashboard-Verlauf (Bring! selbst sieht nur das eine Konto).

**Müllabfuhr:** Viele Gemeinden bzw. Abfallbetriebe bieten den Abfuhrkalender als ICS-Datei oder
Kalender-Abo an. Den Link bei „Müllabfuhr: Kalender“ eintragen – oder die Datei als `abfall.ics` in
`/mnt/user/appdata/family-dashboard/` legen und dort nur `abfall.ics` eintragen. Ab 12 Uhr am Vortag
erscheint „Heute Abend rausstellen: …“.
Kombinierte Termine wie „Restmüll/Biotonne“ (z. B. Landkreis Nürnberger Land) werden in einzelne Tonnen
aufgeteilt. Beim Abfuhrkalender Nürnberger Land: Gemeinde, Ort, Straße (ggf. Hausnummer) wählen, dann
mit Rechtsklick auf „Termine in meinen Kalender importieren“ die Link-Adresse kopieren.

**Schule (Schulmanager Online):** In der Unraid-Vorlage E-Mail und Passwort des **Eltern-Zugangs**
eintragen und bei „Schulmanager: Kinder“ den Vornamen des Kindes. Die Kachel zeigt die Hausaufgaben
der letzten 7 Tage und, falls die Schule den Bereich nutzt, angekündigte Schulaufgaben und Tests.
Abruf alle 30 Minuten, nur lesend. Schulmanager hat keine offizielle Schnittstelle – das Dashboard nutzt
dieselbe wie die Web-App; ändert Schulmanager etwas, kann die Kachel ausfallen (der letzte Stand bleibt
sichtbar). Zwei-Faktor-Anmeldung wird nicht unterstützt.

Alle Einstellungen sind Umgebungsvariablen – in der Unraid-Vorlage oder als Datei
`/mnt/user/appdata/family-dashboard/.env`. Eine Übersicht steht in [`.env.example`](.env.example).

Eigene Sprüche: eine Datei `quotes.json` im Datenordner ersetzt die mitgelieferte Liste
(gleiches Format wie `server/modules/quote/quotes.json`).

## Entwicklung

Voraussetzung: Node.js 22.18 oder neuer (führt TypeScript direkt aus).

```bash
npm install
```

```bash
npm run dev:server
```

```bash
npm run dev:web
```

Der Server läuft auf Port 8080, die Oberfläche mit Live-Neuladen auf <http://localhost:5173>.
Läuft der Server lokal als root, `PUID=0 PGID=0` setzen.

```bash
npm run typecheck && npm test && npm run build
```

Aufbau, Module und Regeln: siehe [`CLAUDE.md`](CLAUDE.md).
