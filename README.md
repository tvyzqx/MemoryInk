# MemoryInk

Ein modernes Fotobuch-Erstellungstool mit automatischem Layout, Template-System und druckfertigem PDF-Export.

[![CI](https://github.com/tvyzqx/MemoryInk/actions/workflows/ci.yml/badge.svg)](https://github.com/tvyzqx/MemoryInk/actions/workflows/ci.yml)

## Features

- **Bilder importieren** — Drag & Drop, EXIF-Daten automatisch auslesen
- **Cloud-Import** — immich-Alben, WebDAV-/iCloud-Ordner (mit Unterordnern), Google Photos, Dropbox; es werden die Originale übernommen
- **Intelligente Bildanalyse** — Qualitätsbewertung, Szenerkennung, Gesichtserkennung, Duplikat-Erkennung
- **Automatische Sortierung** — Nach Datum, Format, GPS, Kamera
- **Template-System** — Buch- und Seiten-Templates (JSON-basiert) mit visuellem Editor
- **Auto-Layout** — chronologisch nach EXIF-Aufnahmedatum, Hoch-/Querformat passend zu den Slots, abwechslungsreiche Layouts, Cover mit Titel
- **Visueller Editor** — maßstabsgetreu wie im Druck: Cover, Rückseite und Seiten bearbeiten, Zoom/Pan, Text inline mit eingebetteten Schriften, Drag & Drop, effektive Bildauflösung (dpi) pro Bildplatz mit Warnung unter 200 dpi bzw. unter dem Mindestwert des gewählten Druckerei-Presets (z. B. 250 dpi für „Professionelle Druckerei“), einblendbare Hilfslinien für Beschnitt und Sicherheitsabstand (Taste G), Text-Toolbar mit vertikaler Ausrichtung und Zeilenabstand, Doppelseiten-Ansicht (Taste D), Bilder per Drag & Drop zwischen Bildplätzen verschieben bzw. tauschen (auch zwischen den Seiten einer Doppelseite und mit dem Cover), Seite duplizieren, Hintergrundfarbe pro Seite (im PDF bis in den Beschnitt), Bild pro Bildplatz drehen (90°), spiegeln, Schwarzweiß/Sepia (Editor per CSS, Export mit denselben Farbmatrizen per sharp), Blättervorschau des ganzen Buchs (Taste B, Doppelseiten wie gebunden, offline), Textüberlauf rot markiert, Einpassung pro Bildplatz („Füllen“/„Ganz zeigen“) und Zoom-Regler in der Bildleiste, Zoom per Tastatur (+ / − / 0) und Ausschnitt per Pfeiltasten (mit Shift fein) beim gewählten Bild, Knopf „Ausschnitt zentrieren“, Zoom und Ausschnitt rückgängig machbar (eine Geste = ein Schritt), eigene Seitenvorlagen direkt aus dem Editor („Layout anpassen…“), mehrere Bilder einer Seite per Shift-/Strg-Klick wählen und gemeinsam drehen, spiegeln, tönen oder einpassen (ein Rückgängig-Schritt), Ablage **„Zum Einsetzen“**: Fotos, die das Buch verlassen (Bildplatz geleert, durch ein anderes Foto ersetzt, Seite oder Rückseite gelöscht, Layout mit weniger Plätzen), stehen oben in der Bildleiste hervorgehoben, bis sie wieder auf einem Bildplatz sind; „Zurücklegen“ schiebt sie zu den verfügbaren Bildern (Feld `pending` am Projektbild, wird gespeichert und abgeglichen; „Layout generieren“ leert die Ablage). Beim Wechsel des Seitenlayouts wandern die Fotos der Reihe nach in die Plätze des neuen Layouts (gleichnamige Plätze behalten Ausschnitt und Zoom), Texte ebenso; Texte ohne Platz bleiben verborgen erhalten und kehren beim Zurückwechseln zurück
- **Druckfertiger PDF-Export** — Innenteil + Umschlag (mit Buchrücken), Beschnitt, TrimBox/BleedBox, Schnittmarken (optional), CMYK & PDF/X-1a/X-3/X-4 via Ghostscript (X-4 ab Ghostscript 10.05), Preflight-Prüfbericht; Prüfhinweise lassen sich ignorieren (im Projekt gespeichert), während des Exports Laufzeit mit Schätzung und „Abbrechen“; Klick auf eine Seite in der Seitenleiste öffnet sie im Editor
- **Umschlag als eine Fläche** — Rückseite, Buchrücken und Vorderseite gemeinsam gestalten (Schalter „Umschlag als eine Fläche“ im Layout-Bereich des Covers), z. B. ein Panoramafoto über den ganzen Umschlag; eigene Umschlag-Layouts (Kategorie `cover-spread`), Rücken als Markierung im Editor
- **Projekte wechseln** — Klick auf den Titel „MemoryInk“ führt zur Startseite: zuletzt bearbeitetes Fotobuch fortsetzen oder ein neues beginnen; importierte Fotos lassen sich wieder entfernen (× am Vorschaubild, rückgängig machbar)
- **Druckerei-Presets** — Pixum, CEWE, dm, Professionelle Druckereien (Fogra39)
- **Smartphone & Tablet** — auf dem Handy (bis 768 px Breite oder quer gehalten) füllt die Seite den Bildschirm, Seiten (Filmstreifen), Fotos, Layout, Bearbeiten und Ansicht öffnen sich als Bereiche über der unteren Werkzeugleiste (quer: als Spalte rechts); Foto antippen und dann den Bildplatz antippen (statt Drag & Drop; ein angetippter leerer Platz öffnet die Fotos, das nächste Foto kommt direkt hinein), Bild verschieben/tauschen per Knopf, Wischen wechselt die Seite (auch in der Blättervorschau), zwei Finger zoomen das gewählte Bild, ein Finger verschiebt den Ausschnitt, Textplatz zweimal antippen zum Schreiben; Tablets im Hochformat (769–1024 px) behalten die Seitenleiste und öffnen „Fotos & Layout“ als Schublade; Touch-Ziele mindestens 44 px, Dialoge passen in den sichtbaren Bereich (auch mit Bildschirmtastatur)
- **PWA** — Offline-fähig, installierbar auf Desktop & Mobile
- **Lokale Speicherung** — Projekte und Originalbilder in IndexedDB, „Zuletzt bearbeitet“ auf der Startseite, kein Cloud-Konto erforderlich
- **Schriften** — Playfair Display, Lato, Open Sans, Montserrat, Roboto (selbst gehostet, im PDF als TrueType eingebettet — keine Type3-Schriften)

---

## Projektstruktur

```
memoryink/
├── packages/
│   ├── core/              # Shared Types, Utilities, Templates
│   ├── image-analyzer/    # EXIF, Sortierung, Gruppierung, KI-Analyse
│   ├── layout-engine/     # Auto-Layout Generator
│   ├── pdf-exporter/      # PDF-Export (Puppeteer + pdf-lib)
│   ├── api/               # Fastify REST API (optionaler Backend)
│   └── web/               # React 19 Frontend (Vite, PWA)
├── templates/
│   ├── books/             # 7 Buch-Templates (Hochzeit, Reise, Baby, ...)
│   └── pages/             # 16 Seiten-Templates (Vollbild, Grid, Text, ...)
└── docs/                  # Dokumentation
```

---

## Schnellstart

### Voraussetzungen

- Node.js 20+ (empfohlen: 24 LTS, wie in Docker und CI)
- pnpm 9+

### Installation

```bash
# Repository klonen
git clone https://github.com/tvyzqx/MemoryInk.git
cd MemoryInk

# Dependencies installieren
pnpm install

# Alle Packages bauen
pnpm build
```

### Development

```bash
# Web-Frontend (Port 3000)
pnpm --filter @memoryink/web dev

# API-Server (Port 3001) — optional
pnpm --filter @memoryink/api dev

# Oder alles gleichzeitig
pnpm dev
```

### Tests

```bash
# Alle Unit Tests
pnpm test

# Einzelnes Package
pnpm --filter @memoryink/core test
pnpm --filter @memoryink/image-analyzer test

# E2E Tests (Playwright)
pnpm --filter @memoryink/web test:e2e
```

Die Specs `e2e/*.mobile.spec.ts` laufen im Playwright-Projekt `mobile` (Pixel 7 mit Touch, Chromium; dazu Querformat und Tablet per Viewport), alle anderen in `chromium`/`firefox`: `pnpm --filter @memoryink/web test:e2e --project=chromium --project=mobile`. Die Export-Tests gegen eine laufende API laufen mit `E2E_API=1`. Der Login-Test (`e2e/10-auth-token.spec.ts`) braucht zusätzlich eine API mit `MEMORYINK_AUTH=token`, einen Web-Build, der auf diese API zeigt (`E2E_TOKEN_WEB=http://localhost:…`), und ein Token (`E2E_TOKEN`, aus `user add e2e`). Der Konto-Test (`e2e/12-account.spec.ts`) löscht die Cloud-Daten seines Nutzers und braucht deshalb ein eigenes Token (`E2E_ACCOUNT_TOKEN`, aus `user add e2e-konto`; anderer Name per `E2E_ACCOUNT_USER`).

### Docker

```bash
# Production
docker compose up -d

# Development mit Hot-Reload
docker compose -f docker-compose.dev.yml up
```

---

## Anmeldung (API absichern)

Ohne weitere Konfiguration ist die API **offen** (`MEMORYINK_AUTH=none`): Alle Anfragen laufen als impliziter Nutzer `local`, und das Log warnt beim Start. Das passt für den Betrieb auf dem eigenen Rechner. Sobald die API im Netz erreichbar ist, eine der beiden Anmeldearten einschalten:

**Token** (`MEMORYINK_AUTH=token`): Nutzer werden per CLI angelegt. Das Token wird nur einmal ausgegeben, gespeichert wird nur sein SHA-256-Hash.

```bash
node packages/api/dist/cli.js user add anna      # Token einmal ausgeben
node packages/api/dist/cli.js user list
node packages/api/dist/cli.js user revoke anna   # Token und Sitzungen sofort ungültig

# im Docker-Container
docker compose exec api node packages/api/dist/cli.js user add anna
```

Die Web-App fragt vor dem Export nach dem Token (Login-Dialog). Skripte schicken `Authorization: Bearer <Token>`.

**Reverse-Proxy** (`MEMORYINK_AUTH=proxy`): Authelia, Authentik oder oauth2-proxy melden an und reichen den Nutzernamen im Header `Remote-User` (`MEMORYINK_AUTH_HEADER`) weiter. Der Header zählt nur bei Verbindungen von `MEMORYINK_TRUSTED_PROXIES` (Pflicht). Unbekannte Namen werden beim ersten Aufruf als Nutzer angelegt und lassen sich per `user revoke` sperren.

Für beide Arten gilt:

- Jeder Nutzer sieht nur seine eigenen Projekte. Fremde Projekte, Exporte und Bilder ergeben 404.
- Projekte aus der Zeit vor der Anmeldung (ohne Besitzer bzw. als `local` angelegt) gehen an den **ersten angelegten Nutzer**.
- Schreibende Anfragen aus dem Browser brauchen den Header `X-MemoryInk-Client: web` (CSRF-Schutz). Mit Bearer-Token entfällt das.
- Die Web-App muss in `CORS_ORIGINS` stehen, wenn sie unter einer anderen Origin läuft als die API (z. B. `http://fotobuch.local:3000`).
- `SESSION_SECRET` fest setzen (mind. 32 Zeichen, `openssl rand -hex 32`). Die Sitzungen liegen in SQLite und überstehen so einen Neustart.
- Eine Anmeldung gilt `SESSION_MAX_AGE_DAYS` Tage (Standard 365) und verlängert sich bei jeder Nutzung; Abmelden und Widerruf (`memoryink user revoke`) wirken sofort.
- **Konto im Kopfbereich:** „Anmelden“ (Token einmal pro Browser), angemeldet „👤 Name“ mit **„Anderes Gerät anmelden“** (Einmal-Link + QR-Code, 15 Minuten gültig, nur einmal nutzbar; der Code steht im URL-Fragment `#login=…` und erreicht so keine Server-Logs) und **„Abmelden“** (z. B. um ein anderes Konto zu nutzen).
- `POST /session` ist auf 10 Versuche pro Minute und IP begrenzt (`LOGIN_RATE_LIMIT`), Uploads auf 600 pro Minute und Nutzer (`UPLOAD_RATE_LIMIT`).
- Google-Photos-Verbindungen gelten pro Nutzer.

### In der Cloud sichern (Synchronisation)

Projekte bleiben lokal im Browser. Pro Projekt lässt sich im Editor-Kopf **„In der Cloud sichern“** einschalten (bei `token` mit Anmeldung): Dann gehen das Projekt und die Originalbilder an die API, Änderungen werden nach dem automatischen Speichern übertragen und beim Öffnen abgeglichen. Auf einem zweiten Gerät erscheint das Projekt auf der Startseite unter **„In der Cloud“** und lässt sich laden. Haben zwei Geräte gleichzeitig geändert, werden die Stände zusammengeführt (pro Projektfeld, Seite, Layout, Bild- oder Textplatz): Verschiedene Änderungen bleiben alle erhalten. Hat nur dieselbe Stelle auf beiden Geräten einen anderen Wert, gewinnt das Gerät, das zuletzt speichert; es zeigt dann „N Änderungen von einem anderen Gerät überschrieben – ansehen“, und dort lässt sich jede Änderung einzeln zurückholen. Die anderen Geräte erfahren es beim nächsten Abgleich („… auf einem anderen Gerät überschrieben“) und können ihre Fassung ebenso zurückholen. Auf einem zweiten Gerät erscheinen die Bilder zuerst als Vorschau vom Server (auch HEIC-Fotos, die der Server umwandelt); die Originale bleiben in der Cloud, bis sie gebraucht werden. Wer ein Projekt ohne Verbindung bearbeiten will, schaltet im Cloud-Status **„Offline verfügbar halten“** ein. Der PDF-Export synchronisierter Projekte läuft auf dem Server aus den hochgeladenen Originalen. Beim Löschen eines synchronisierten Projekts fragt die App **„Nur auf diesem Gerät“** oder **„Überall“**; andere Geräte entfernen ihre Kopie dann selbst bzw. bieten „Wiederherstellen“ an, wenn sie noch nicht übertragene Änderungen haben. Details: [docs/cloud-sync.md](./docs/cloud-sync.md).

**Eigene Vorlagen** (Seitenvorlagen aus dem Vorlagen-Editor und eigene Buch-Templates) gleicht die App automatisch mit dem Konto ab, sobald der Server erreichbar und man angemeldet ist (ohne Anmeldung: immer) — beim Start, nach dem Speichern einer Vorlage, beim Zurückkehren in den Tab und jede Minute. Auf einem neuen Gerät kommen die eigenen Vorlagen dazu, lokale werden hochgeladen; Löschen und Ändern wirken auf allen Geräten. Hat dieselbe Vorlage auf zwei Geräten verschiedene Änderungen, behält die Vorlage die Fassung des anderen Geräts, die eigene bleibt als Kopie „… (dieses Gerät)“ erhalten (Hinweis auf der Startseite). Unter **„Eigene Vorlagen …“** im Cloud-Konto (rote Zahl = offene Konflikte) stehen beide Fassungen nebeneinander; „Diese behalten“ legt die gewählte unter die ursprüngliche ID (Buch-Templates, die die Kopie benutzen, zeigen danach wieder darauf) und löscht die andere. Dieselbe Liste bearbeitet und löscht eigene Seitenvorlagen und Buch-Templates. Projekte behalten ihre Kopien der Vorlagen.

### Cloud-Konto: Speicher, Export, Löschen

Auf der Startseite zeigt **„Cloud-Konto“** den belegten Speicher (und das Kontingent, falls gesetzt). **„Alle Daten herunterladen (ZIP)“** liefert alle Projekte (`project.json`) mit ihren Originalbildern und die eigenen Vorlagen (`templates.json`). **„Cloud-Daten löschen …“** entfernt nach Eingabe des Kontonamens alle Projekte und Bilder des Kontos vom Server und leert die Vorlagen-Bibliothek; vorher lädt die App fehlende Originale auf das Gerät. Die Projekte bleiben auf allen Geräten als lokale Projekte erhalten, die eigenen Vorlagen ebenso (sie werden beim nächsten Abgleich wieder gesichert). Ist das Kontingent erschöpft, zeigt der Cloud-Status „Cloud-Speicher voll“, und die Bilder werden hochgeladen, sobald wieder Platz ist.

**„Aus ZIP wiederherstellen …“** spielt so ein ZIP wieder ein, etwa nach dem Löschen oder auf einem neuen Server. Projekte und Vorlagen, die schon in der Cloud sind, bleiben unverändert (ein zweiter Import schadet also nicht), gelöscht markierte werden wiederhergestellt; Revisionen bleiben erhalten, damit Geräte ohne Zusammenführen weitermachen. Liegen Projekte mit derselben ID ohne Synchronisation auf dem Gerät, bietet die App **„Wieder verbinden“** an. Der Import gilt fürs Kontingent; nicht passende Importe lehnt der Server ab. Ohne Anmeldung (`none`) und für Umzüge spielt der Admin das ZIP per `user import` ein (ohne Kontingentprüfung).

### Betrieb: Aufräumen, Kontingent, Monitoring

Die API räumt einmal am Tag auf (`GC_INTERVAL_HOURS`): Bilder, die kein Projekt mehr braucht (nach `GC_BLOB_GRACE_HOURS`), gelöschte Projekte nach `TOMBSTONE_TTL_DAYS`, den Vorschau-Cache (über `PREVIEW_CACHE_MAX_BYTES` die am längsten nicht gebrauchten zuerst) und abgelaufene Sitzungen. Konten werden nie automatisch gelöscht.

```bash
node packages/api/dist/cli.js user list                     # mit Speicher, Kontingent, letzter Aktivität
node packages/api/dist/cli.js user quota anna 20G           # oder: default | unlimited
node packages/api/dist/cli.js user export anna anna.zip     # alle Daten als ZIP
node packages/api/dist/cli.js user import anna anna.zip     # ZIP einspielen (auch: local)
node packages/api/dist/cli.js user delete anna --yes        # Konto mit allen Daten löschen
node packages/api/dist/cli.js gc --dry-run                  # Aufräumen (ohne --dry-run: wirklich)
node packages/api/dist/cli.js stats
```

`GET /health` prüft Datenbank, Bild- und Vorschau-Verzeichnis (`503` bei Fehler). `GET /metrics` liefert Kennzahlen im Prometheus-Format (Konten, Projekte, Speicher, Vorschau-Cache, Exporte, letzter Aufräumlauf, abgelehnte Uploads): mit `METRICS_TOKEN` als `Authorization: Bearer …`, sonst nur bei direkten Anfragen von `127.0.0.1` (nicht über einen Reverse-Proxy).

---

## Betrieb auf einem eigenen Server (systemd + nginx)

Ohne Docker läuft die API als systemd-Dienst hinter einem vorhandenen nginx; die Web-App liegt als statischer Build daneben und spricht die API unter `/api/` derselben Domain an (keine CORS-Probleme mit Cookies).

**1. Nutzer, Verzeichnisse, Werkzeuge**

```bash
useradd --system --home-dir /var/lib/memoryink --no-create-home --shell /usr/sbin/nologin memoryink
mkdir -p /var/lib/memoryink/{exports,tmp} && chown -R memoryink:memoryink /var/lib/memoryink && chmod 750 /var/lib/memoryink
pnpm install && pnpm --filter '!@memoryink/web' build   # Web-App in Schritt 5
```

Ghostscript (ab 10.05 für PDF/X-4), das CMYK-Profil (z. B. `ISOcoated_v2_eci.icc` für Fogra39) und ein Chromium gehören in ein festes Verzeichnis außerhalb von `/tmp`, etwa `/opt/memoryink-runtime/{gs,icc,chrome}`, lesbar für den Nutzer `memoryink` (Bezug ohne Paketmanager: [docs/pdfx-pruefung.md](./docs/pdfx-pruefung.md), Abschnitt 1).

**2. Konfiguration** in `/etc/memoryink/api.env` (`root:memoryink`, `chmod 640`, nicht ins Repo):

```ini
NODE_ENV=production
HOST=127.0.0.1                     # nur lokal, nginx davor
PORT=3910
MEMORYINK_AUTH=token
SESSION_SECRET=<openssl rand -hex 32>
CORS_ORIGINS=https://fotobuch.example.org
COOKIE_SECURE=true
MEMORYINK_TRUSTED_PROXIES=127.0.0.1
DATA_DIR=/var/lib/memoryink
EXPORT_DIR=/var/lib/memoryink/exports
TEMP_DIR=/var/lib/memoryink/tmp
QUOTA_BYTES=10G
MAX_CONCURRENT_EXPORTS=2
GHOSTSCRIPT_PATH=/opt/memoryink-runtime/gs/gs
MEMORYINK_CMYK_ICC=/opt/memoryink-runtime/icc/ISOcoated_v2_eci.icc
PUPPETEER_EXECUTABLE_PATH=/opt/memoryink-runtime/chrome/chrome-linux64/chrome
```

**3. Dienst** `/etc/systemd/system/memoryink-api.service`:

```ini
[Unit]
Description=MemoryInk API
After=network.target

[Service]
User=memoryink
Group=memoryink
EnvironmentFile=/etc/memoryink/api.env
Environment=HOME=/var/lib/memoryink
WorkingDirectory=/opt/memoryink
ExecStart=/usr/bin/node packages/api/dist/index.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/memoryink
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
UMask=0027
# kein MemoryDenyWriteExecute: Node und Chromium brauchen JIT

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload && systemctl enable --now memoryink-api
journalctl -u memoryink-api -f
curl -s http://127.0.0.1:3910/health
```

Konten mit derselben Umgebung anlegen (das Token erscheint nur einmal):

```bash
cd /opt/memoryink
runuser -u memoryink -- sh -c 'set -a; . /etc/memoryink/api.env; set +a; exec node packages/api/dist/cli.js "$@"' sh user add anna
```

**4. nginx** (im HTTPS-Server-Block der Domain; bei HestiaCP als eigene Datei `/home/<user>/conf/web/<domain>/nginx.ssl.conf_<name>`, danach `nginx -t && systemctl reload nginx`):

```nginx
location ^~ /api/ {
    proxy_pass http://127.0.0.1:3910/;          # Präfix /api/ abschneiden
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header Connection "";
    client_max_body_size 1024m;                 # Export-Uploads, ZIP-Import
    proxy_request_buffering off;
    proxy_buffering off;                        # PDF/ZIP-Downloads streamen
    proxy_read_timeout 600s;                    # lange PDF/X-Exporte
    proxy_send_timeout 600s;
}

# PWA-Updates nicht hinter Caches verstecken
location ~ ^/(sw\.js|registerSW\.js|manifest\.webmanifest|index\.html)$ {
    add_header Cache-Control "no-cache, must-revalidate" always;
    try_files $uri =404;
}
```

`add_header` in einer `location` ersetzt die des Server-Blocks: HSTS dort ggf. wiederholen. `X-Forwarded-For` muss die echte Client-IP enthalten, sonst gilt das Login-Limit (`LOGIN_RATE_LIMIT`) für alle Nutzer hinter derselben Proxy-IP. Hinter Cloudflare dafür in nginx `set_real_ip_from <Cloudflare-Netze>` und `real_ip_header CF-Connecting-IP` setzen; dann ist `$remote_addr` die echte IP.

**5. Web-Build** mit der API-Adresse (wenn nginx direkt `packages/web/dist` ausliefert, ist jeder Build sofort live — Test-Builds daher mit `--outDir` woandershin):

```bash
# einmalig auf dem Server (nicht im Repo, per .gitignore ausgeschlossen):
echo 'VITE_API_URL=https://fotobuch.example.org/api' > packages/web/.env.production.local
pnpm --filter @memoryink/web build
```

Mit dieser Datei baut auch ein einfaches `pnpm build` die Web-App für die eigene API; ohne sie zeigt der Build auf `http://localhost:3001`, und Export, Anmeldung und Cloud-Sync scheitern. Test-Builds überschreiben die Adresse über die Umgebung (`VITE_API_URL=http://localhost:3901 pnpm --filter @memoryink/web build --outDir /tmp/…`), denn gesetzte Umgebungsvariablen gehen den `.env`-Dateien vor.

**Cloudflare davor:** Uploads sind je Request auf 100 MB begrenzt (Free/Pro); einzelne Originale und Export-Uploads bleiben meist darunter, große ZIP-Importe nicht (dann per `user import` auf dem Server). Die Browser-Cache-TTL von Cloudflare überschreibt sonst `no-cache` für `sw.js` — eine Cache-Regel „Bypass cache“ für `/sw.js`, `/registerSW.js`, `/manifest.webmanifest` und `/index.html` anlegen (bzw. „Respect existing headers“) und nach jedem Build den Cache für diese Dateien leeren. `/api/*` cacht Cloudflare nicht (dynamische Antworten).

Update: `git pull && pnpm install && pnpm build && systemctl restart memoryink-api`.

---

## Umgebungsvariablen

### Web-Frontend (`packages/web/.env`)

| Variable | Beschreibung | Beispiel |
|----------|-------------|---------|
| `VITE_API_URL` | URL des API-Servers | `http://localhost:3001` |
| `VITE_DROPBOX_APP_KEY` | Dropbox App-Schlüssel für Chooser API | `abc123xyz` |

### API-Server (`packages/api/.env`)

| Variable | Beschreibung | Standard |
|----------|-------------|---------|
| `PORT` | Server-Port | `3001` |
| `HOST` | Bind-Adresse | `0.0.0.0` |
| `MEMORYINK_AUTH` | Anmeldung: `none`, `token` oder `proxy` (siehe [Anmeldung](#anmeldung-api-absichern)) | `none` |
| `MEMORYINK_AUTH_HEADER` | Header mit dem Nutzernamen bei `proxy` | `Remote-User` |
| `MEMORYINK_TRUSTED_PROXIES` | IPs/CIDRs des Reverse-Proxys, kommagetrennt (Pflicht bei `proxy`; gilt auch für `X-Forwarded-*`) | — |
| `CORS_ORIGINS` | Erlaubte Origins der Web-App, kommagetrennt | ohne Angabe: nur `http://localhost:*` (außer `NODE_ENV=production`) |
| `COOKIE_SECURE` | Session-Cookie mit `Secure`: `auto` (bei HTTPS), `true`, `false` | `auto` |
| `LOGIN_RATE_LIMIT` | Login-Versuche pro Minute und IP | `10` |
| `UPLOAD_RATE_LIMIT` | Uploads (Sync-Bilder, temporäre Exporte) pro Minute und Nutzer | `600` |
| `SESSION_SECRET` | Geheimer Schlüssel für Sessions (mind. 32 Zeichen) | zufällig generiert (Sitzungen enden beim Neustart) |
| `SESSION_MAX_AGE_DAYS` | Gültigkeit einer Anmeldung in Tagen, gleitend verlängert (1–3650) | `365` |
| `DATA_DIR` | Verzeichnis der SQLite-Datenbank (Projekte, Nutzer, Sitzungen) | `./data` |
| `EXPORT_DIR` | Verzeichnis für Exports | `./data/exports` |
| `BLOB_DIR` | Bilder für die Cloud-Synchronisation (inhaltsadressiert, `/sync/blobs`) | `$DATA_DIR/blobs` |
| `BLOB_MAX_BYTES` | Größte Bilddatei für `/sync/blobs` | `52428800` (50 MB) |
| `SYNC_DOC_MAX_BYTES` | Größtes Projekt-Dokument für `PUT /sync/projects/:id` | `2097152` (2 MB) |
| `PREVIEW_DIR` | Cache für Vorschauen (`/sync/blobs/:sha256/preview`) und umgewandelte HEIC-Bilder | `$DATA_DIR/previews` |
| `QUOTA_BYTES` | Speicher pro Konto für Originale, z. B. `10G` (pro Konto per `user quota` änderbar) | unbegrenzt |
| `GC_INTERVAL_HOURS` | Aufräumjob im API-Prozess, `0` = aus (CLI: `gc`) | `24` |
| `GC_BLOB_GRACE_HOURS` | Schonfrist für Bilder ohne Projekt | `72` |
| `TOMBSTONE_TTL_DAYS` | Aufbewahrung „überall gelöschter“ Projekte für andere Geräte | `90` |
| `PREVIEW_CACHE_MAX_BYTES` | Obergrenze des Vorschau-Caches, `0` = keine | `2G` |
| `METRICS_TOKEN` | Bearer-Token für `GET /metrics` | — (nur Loopback) |
| `IMPORT_MAX_BYTES` | Größte ZIP-Datei für `POST /account/import` (`unlimited` möglich) | `20G` |
| `HEIC_CONVERTER` | Werkzeug für HEIC/HEIF: `auto` (`heif-dec`, `heif-convert`, `magick`, `convert`), ein Werkzeugname bzw. -pfad oder `none` | `auto` |
| `GOOGLE_CLIENT_ID` | Google OAuth Client ID | — |
| `GOOGLE_CLIENT_SECRET` | Google OAuth Client Secret | — |
| `TEMP_DIR` | Arbeitsverzeichnis für temporäre Exporte | `./data/tmp` |
| `TEMPLATES_DIR` | Verzeichnis mit `pages/*.json` | `<repo>/templates` |
| `EXPORT_TTL_MS` | Wie lange temporäre Exporte abrufbar bleiben | `1800000` (30 min) |
| `MAX_CONCURRENT_EXPORTS` | Gleichzeitige Exporte (Chromium/Ghostscript) | `2` |
| `MEMORYINK_CMYK_ICC` | Pfad zum CMYK-Ausgabeprofil (z. B. Fogra39) | — |
| `MEMORYINK_ICC_DIR` | Zusätzliches Suchverzeichnis für ICC-Profile | — |
| `GHOSTSCRIPT_PATH` | Ghostscript-Binary | `gs` |
| `PUPPETEER_EXECUTABLE_PATH` | Eigenes Chromium (z. B. im Docker-Image) | Puppeteer-Chrome |

---

## Tech Stack

| Komponente | Technologie |
|------------|-------------|
| Frontend | React 19, TypeScript, Vite, Zustand |
| Canvas Editor | Konva.js (react-konva) |
| PDF Export | Puppeteer + pdf-lib |
| Bildverarbeitung | Sharp |
| API Server | Fastify 5 |
| Datenbank | SQLite (better-sqlite3) |
| Sessions | @fastify/session + @fastify/cookie |
| Monorepo | pnpm Workspaces |
| Tests | Vitest, Playwright |
| CI/CD | GitHub Actions |
| Container | Docker + nginx |
| PWA | vite-plugin-pwa (Workbox) |

---

## Template-System

### Seiten-Templates (JSON)

```json
{
  "id": "two-landscape",
  "name": "Zwei Querformat",
  "category": "duo",
  "slots": [
    { "id": "top", "type": "image", "x": 5, "y": 5, "width": 90, "height": 43, "imageFit": "cover" },
    { "id": "bottom", "type": "image", "x": 5, "y": 52, "width": 90, "height": 43, "imageFit": "cover" }
  ]
}
```

Koordinaten sind in Prozent (0–100) relativ zur Seitengröße ohne Beschnitt — bei Umschlag-Layouts (`"category": "cover-spread"`) relativ zum ganzen Umschlag (Rückseite | Rücken | Vorderseite); sie werden nur für den Umschlag als eine Fläche angeboten. Optional: `background` (Seitenfarbe `#rrggbb`, gilt, solange die Seite keine eigene Farbe hat) und `margin` (Rand in Prozent der Seitenkante, 0–25; nur Gestaltungshilfe im Vorlagen-Editor, wird nicht gedruckt).

### Buch-Templates

Buch-Templates definieren Größe, Beschnitt, Seitenfolge und Farbschema:

```json
{
  "id": "wedding-elegant",
  "category": "wedding",
  "defaultSize": { "width": 210, "height": 210, "unit": "mm" },
  "bleed": 3,
  "pageSequence": [
    { "templateId": "title-page", "repeat": "once" },
    { "templateId": "full-bleed", "repeat": "auto" }
  ]
}
```

`repeat`: `"once"` und eine Zahl (feste Seiten in dieser Reihenfolge am Buchanfang), `"auto"` (alle automatischen Layouts teilen sich die übrigen Bilder; pro Seite wird das passendste gewählt, möglichst abwechselnd). Die Titelseite (`coverTemplateId`) bekommt das größte passende Bild und den Projektnamen. Optional legt `backCoverTemplateId` die Vorlage der gestalteten Rückseite fest (alle eingebauten Buch-Templates: `back-cover`, Bild und Text): „Layout generieren“ legt die Rückseite mit dieser Vorlage an und setzt in ihren größten Bildplatz ein Foto, das im Buch nicht vorkommt (passende Ausrichtung), sonst das letzte Foto außer dem Titelfoto; Texte bleiben leer. Für den Text der Rückseite bietet die Textleiste (Textplatz der Rückseite gewählt) **„Text vorschlagen“** an: Titel und Zeitraum, mit Umfang („42 Fotos auf 24 Seiten“), ein erzählender Satz oder nur der Zeitraum — aus dem Projektnamen („Mein Fotobuch“ zählt nicht), dem Aufnahmezeitraum der Fotos im Buch (EXIF-Datum, ohne EXIF das Dateidatum; Tage bis gut zwei Monate, darüber Monate bzw. Jahre, z. B. „3.–17. Juli 2026“, „März – Oktober 2026“, „2019–2026“) und der Seitenzahl. Die Auswahl ersetzt den Text des Felds und ist rückgängig machbar (`suggestBackCoverTexts` in core). Ohne Angabe bekommt die Rückseite nur die Farbe der Titelseite und lässt sich im Editor mit „+ Rückseite gestalten“ hinzufügen; „Rückseite entfernen“ (Seitenleiste, Rückseite gewählt) macht das rückgängig.

**Eigene Buch-Templates:** Im Schritt „Buch-Template auswählen“ legt „+ Eigenes Buch-Template“ ein neues an, „Anpassen“ öffnet ein eingebautes als Kopie, „Bearbeiten“/„Löschen“ gelten für eigene (★, Kategorie „Eigene“). Der Buch-Template-Editor hat links Name, Kategorie, Beschreibung, Format (Vorgaben oder Breite/Höhe in mm), Beschnitt, Schriften und ein optionales Farbschema; in der Mitte Titelseite, Rückseite („Rückseite gestalten“/„Entfernen“) und Seitenfolge (einmal / mehrmals / automatisch, verschieben per Ziehen oder ↑/↓); rechts alle Seitenvorlagen inklusive eigener zum Hinzufügen bzw. als Titelseite. „Aus aktuellem Projekt übernehmen“ setzt Format, Beschnitt, Schriften, Titelseite und (falls gestaltet) Rückseite des offenen Projekts ein, dazu die erste Seite einmal und alle weiteren Layouts automatisch (`bookTemplateFromProject`). Gespeichert wird im Browser (`localStorage`, `memoryink:book-templates`) und mit dem Konto abgeglichen („In der Cloud sichern“); Projekte merken sich nur die ID, gebraucht wird das Buch-Template nur beim „Layout generieren“. „Als JSON exportieren“ schreibt ein Paket mit den benutzten eigenen Seitenvorlagen (`format: "memoryink-book-template"`); beim Import kommen fehlende Seitenvorlagen in „Meine Vorlagen“, gleichnamige mit anderem Inhalt und eine schon vergebene Buch-ID bekommen neue IDs (`importBookTemplateBundle` in core).

### Visueller Template-Editor

Der eingebaute Konva-Canvas-Editor erlaubt das Erstellen eigener Seiten-Templates per Drag & Drop und JSON-Export. Mehrere Plätze lassen sich per Shift-/Strg-Klick, Shift-Ziehen (Auswahlrahmen) oder Strg+A wählen und gemeinsam verschieben (Maus, Pfeiltasten: 1 %, mit Shift ein Rasterschritt), ausrichten (links/mittig/rechts/oben/mittig/unten — ein einzelner Platz an der Seite), gleichmäßig verteilen (ab 3 Plätzen) und auf die Breite/Höhe des zuerst gewählten Platzes bringen (`alignSlots`, `distributeSlots`, `matchSlotSize`, `moveSlots` in core).

Die Zeichenfläche hat das Seitenverhältnis des offenen Projekts (ohne Projekt wählbar: 4:3 quer, quadratisch, A4 hoch/quer) und passt sich dem Fenster an; Plätze werden weiterhin in Prozent gespeichert. Beim Verschieben und Größeziehen rasten Plätze an Seitenrändern, Seitenmitte sowie Kanten und Mitten der anderen Plätze ein (rosa Hilfslinien, Abstand 1 %, abschaltbar; sonst am Raster — `snapMove`, `snapResize` in core). Rückgängig/Wiederholen per Knopf oder Strg+Z / Strg+Umschalt+Z / Strg+Y.

**Seite:** „Eigene Seitenfarbe“ setzt die Farbe der Vorlage (`background`; im Editor, in der Vorschau und im PDF, solange die Seite keine eigene Farbe hat). „Rand“ (in Prozent der Seitenkante, mit Umrechnung in mm) zeigt einen gestrichelten Satzspiegel; Plätze rasten an seinen Linien ein, und „In Rand einpassen“ skaliert die gewählten Plätze (ohne Auswahl: alle) so, dass sie den Rand genau ausfüllen. Der Rand wird nicht gedruckt.

**Eigene Vorlagen:** „In meinen Vorlagen speichern“ legt die Vorlage in einer Bibliothek im Browser ab (`localStorage`, Schlüssel `memoryink:templates`, mit dem Konto abgeglichen); sie erscheint in allen Projekten im Seiten-Editor unter „Seiten-Layout“ (mit ★). Nutzt eine Seite sie, kommt eine Kopie ins Projekt (`project.templates`), damit Sync, andere Geräte und der PDF-Export (`POST /export`, `POST /projects/:id/export`) sie kennen; nicht mehr genutzte Kopien fallen wieder heraus (`syncProjectTemplates`). Im Seiten-Editor öffnet „Layout anpassen…“ das Layout der aktuellen Seite (eingebaute Layouts als Kopie, gleiche Platz-IDs, Inhalte bleiben); „Speichern & auf Seite anwenden“ kehrt mit der neuen Vorlage zurück. Wird eine eigene Vorlage erneut gespeichert, ändern sich die Seiten des offenen Projekts mit (ein Rückgängig-Schritt); andere Projekte behalten ihre Kopie, bis die Vorlage dort erneut angewendet wird.

**Drehung und Textstil:** Jeder Platz lässt sich drehen — per Drehgriff am Auswahlrahmen (rastet alle 15° ein), per Gradfeld oder Schnellknöpfen (−90° … +90°); gedreht wird um die Mitte, wie im Seiten-Editor und im PDF. Hilfslinien und Ausrichten rechnen mit dem ungedrehten Rahmen. Textplätze bekommen eine Textstil-Voreinstellung (Schrift, Größe, Farbe, fett/kursiv, Ausrichtung, Zeilenabstand; „Textstil zurücksetzen“), die die Zeichenfläche als „Beispieltext“ zeigt; auf der Seite gilt sie für jeden Text, solange er sie nicht selbst überschreibt. Die API übernimmt nur gültige Werte (`normalizeSlotRotation`, `sanitizeTextStyle` in core).

**Im automatischen Layout:** Im Schritt „Buch-Template auswählen“ listet „Eigene Vorlagen mitverwenden“ alle eigenen Vorlagen mit mindestens einem Bildplatz; angehakte (Standard: alle, abgewählte merkt sich der Browser unter `memoryink:auto-layout-excluded`) teilen sich bei „Layout generieren“ die Bilder mit den automatischen Seiten des Buch-Templates (`extraAutoTemplates` in `generateBookLayout`). Hat ein Buch-Template keine automatischen Seiten, füllen die eigenen Vorlagen den Rest des Buchs.

---

## API-Referenz

### Session

```
GET  /session          — Status: { authMode, authenticated, user? }
POST /session          — Anmelden { token } oder { link } (Code eines Anmeldelinks, token-Modus); { userId } nur im none-Modus
POST /session/link     — Einmal-Anmeldelink für ein weiteres Gerät { code, expiresAt } (angemeldet, token-Modus)
PATCH /session         — Session-Daten aktualisieren
DELETE /session        — Session beenden (Logout)
```

Ohne Anmeldung erreichbar sind nur `GET /health`, `GET /`, `GET /export/presets`, `/session` und `GET /metrics` (eigene Prüfung, s. o.). Alle anderen Routen antworten bei aktiver Anmeldung ohne Nutzer mit 401.

### Projekte

Projekte werden ausschließlich über die Synchronisation geschrieben und gelesen (`/sync/projects`, s. u.). Die früheren Einzel-Endpunkte (`/projects`, `/pages`, `/cover`, `/back-cover`, `/upload`, `/uploads/:filename`) gibt es nicht mehr; beim Start löscht die Datenbank-Migration nie synchronisierte Projekte und die Tabellen `pages` und `images` (ein altes `UPLOAD_DIR` kann gelöscht werden).

```
POST   /projects/:id/export  — synchronisiertes Projekt als PDF exportieren (Bilder aus den hochgeladenen Originalen)
```

### Synchronisation

```
POST   /sync/blobs/missing     — Welche Bilder fehlen? { sha256: [] } → { missing }
PUT    /sync/blobs/:sha256     — Original hochladen (Rohdaten, Content-Type image/*), Hash wird geprüft;
                                 507 { usedBytes, quotaBytes } bei vollem Kontingent
GET    /sync/blobs/:sha256     — Original laden (nur eigene)
GET    /sync/blobs/:sha256/preview?w=1024
                               — Vorschau als WebP (256/512/1024/2048 px, ohne EXIF/GPS, gecacht; HEIC per HEIC_CONVERTER)
GET    /sync/projects?since=   — Eigene synchronisierte Projekte (inkl. gelöschter) → { projects, serverTime, resetAt }
GET    /sync/projects/:id      — { id, revision, document, conflicts }, ETag = Revision, If-None-Match → 304;
                                 ?conflictsAfter=<id>: nur neuere Überschrieben-Hinweise
PUT    /sync/projects/:id      — { document, baseRevision, deviceId?, overwritten? } bzw. If-Match: 201/200 { revision },
                                 409 (Revision veraltet, mit Serverdokument), 422 { missingBlobs }, 413
DELETE /sync/projects/:id      — Mit If-Match, hinterlässt einen Tombstone (410 beim Abruf)
```

```
GET    /sync/library           — { revision, library: { pageTemplates, bookTemplates }, updatedAt, serverTime, resetAt },
                                 ETag = Revision, If-None-Match → 304 (ohne Bibliothek: Revision 0, leer)
PUT    /sync/library           — { library, baseRevision, deviceId? } bzw. If-Match: 200 { revision },
                                 409 mit der aktuellen Bibliothek, 400 { errors } (ungültige oder doppelte Vorlage), 413, 428
```

`resetAt` (auch in `404`/`409`) nennt das letzte „Cloud-Daten löschen“ des Kontos: Geräte, die ein Projekt vorher synchronisiert haben, schalten den Sync dafür ab, statt es neu hochzuladen. Die Vorlagen-Bibliothek führen sie danach ohne Basis zusammen (nichts wird gelöscht).

### Konto

```
GET    /account                — { user, storage: { usedBytes, quotaBytes, blobs, projects, pageTemplates, bookTemplates }, resetAt }
GET    /account/export         — ZIP mit account.json, projects/<Name>-<id>/project.json, images/ und templates.json
POST   /account/import         — ZIP aus /account/export (application/zip) → Bericht; 507 bei vollem Kontingent
DELETE /account/data           — { confirm: <Nutzername> } → alle Projekte und Bilder des Kontos löschen, Vorlagen-Bibliothek leeren
GET    /health                 — { status, checks: { database, blobs, previews } }, 503 bei Fehler
GET    /metrics                — Prometheus (METRICS_TOKEN oder Loopback)
```

Projekt-, Seiten- und Bild-IDs vergibt der Client (`[A-Za-z0-9_-]`, max. 64). `POST /projects/:id/export` exportiert synchronisierte Projekte direkt aus den hochgeladenen Originalen (HEIC wird umgewandelt) und nimmt optional `templates` (eigene Seitenvorlagen) im Body an; die Kopien im Projekt (`project.templates`) gehen vor.

### Cloud-Importe

```
GET    /api/immich/connection                — im Konto gespeicherte Verbindung { stored: { url, keyHint } | null }
PUT    /api/immich/connection { url, apiKey } — prüft den Schlüssel (GET /api-keys/me) und speichert ihn im Konto
DELETE /api/immich/connection                — gespeicherte Verbindung löschen
GET  /api/immich/status                      — genutzte Verbindung, Schlüsselname, Rechte, fehlende Rechte
POST /api/immich/search                      — { query?, description?, ocr?, fileName?, city?, takenAfter?, takenBefore?, albumIds?, personIds?, isFavorite?, limit? }
GET  /api/immich/people | cities             — benannte Personen bzw. Orte für die Suchfilter
GET  /api/immich/people/:id/thumbnail        — Gesichtsbild einer Person
GET  /api/immich/albums                      — Alben (Header x-immich-url, x-immich-key; ohne Header die Verbindung aus dem Konto)
GET  /api/immich/albums/:id/assets           — alle Bilder eines Albums (Album-Liste oder, bei neueren immich-Versionen, seitenweise über /search/metadata)
GET  /api/immich/assets/:id/thumbnail?size=  — thumbnail | preview | fullsize
GET  /api/immich/assets/:id/original         — Originaldatei

GET  /api/google-photos/configured | status | auth-url | callback
POST /api/google-photos/disconnect | sessions
GET  /api/google-photos/sessions/:id[/media-items]
GET  /api/google-photos/proxy-image?url=…&w=&h=   — verkleinerte Fassung; &download=1 = Original (=d, mit EXIF)
```

**Album-/Ordner-Import:** Alle Foto-Dienste laden die **Originale** herunter und legen sie wie lokale Dateien in IndexedDB ab (EXIF, Hash, Export in voller Auflösung, übersteht einen Reload) — mit vier parallelen Downloads, in Achterpaketen, Fortschritt und „Abbrechen“. Fehlgeschlagene Bilder werden genannt, der Rest wird importiert. Ein neues Projekt bekommt den Namen des Albums bzw. Ordners, wenn im Namensfeld noch „Mein Fotobuch“ steht; es entsteht erst mit den ersten Bildern.

| Quelle | Auswahl |
|--------|---------|
| immich | Ein fester API-Key für alle Alben (nur Leserechte: `asset.read`, `asset.view`, `asset.download`, `album.read`, für Personen `person.read`; fehlende Rechte werden angezeigt). Angemeldet wird er im Konto gespeichert (alle Geräte, nie zurück an den Browser; „Cloud-Daten löschen“ entfernt ihn), sonst im Browser. **Alben:** Album wählen (Filter ab sieben Alben, Zeitraum am Album). **Suchen:** Bildinhalt (immich-Smart-Search, die besten 300 Treffer), Text in Beschreibung / Text im Bild / Dateiname, Zeitraum, Ort, Album, Personen, Favoriten – kombinierbar; ohne Bildinhalt alle Treffer nach Datum. Das Projekt heißt dann nach der Suche („Strand · Anna · 1. Juni 2024 – 31. Aug. 2024“). Alle Bilder vorausgewählt, einzeln abwählbar; HEIC/RAW kommen als JPEG in voller Größe (`size=fullsize`, sonst `preview`) |
| WebDAV / iCloud | Ordner durchblättern, Bilder des Ordners vorausgewählt, „Bilder aus Unterordnern mit importieren“ (bis 4 Ebenen, max. 2000 Bilder). Der Browser spricht den Server direkt an: der Server muss CORS für `PROPFIND`/`GET` mit `Authorization` erlauben. Vorschaubilder werden verkleinert im Speicher gehalten |
| Google Photos | Auswahl im Google-Picker (dort auch Alben); die Picker-API liefert keine Albumliste an Apps |
| Dropbox | Dateiauswahl im Dropbox Chooser (Direkt-Links); ganze Ordner bräuchten die Dropbox-API mit OAuth |

---

## Druckfertiger Export

Der Export (`packages/pdf-exporter`) erzeugt pro Buch bis zu drei Dateien:

| Datei | Inhalt |
|-------|--------|
| `<Name>-content.pdf` | Alle Innenseiten im Endformat + Beschnitt |
| `<Name>-cover.pdf` | Umschlag als Druckbogen: Rückseite \| Buchrücken \| Vorderseite |
| `<Name>-report.json` | Prüfbericht (Preflight) mit Fehlern, Warnungen und Hinweisen |

**Korrekturabzug:** Mit `"proof": true` (UI: Button „Korrekturabzug“) entsteht statt der Druckdateien **eine** Datei `<Name>-korrekturabzug.pdf` zum Ansehen und Weitergeben: Umschlag (Rückseite | Rücken | Vorderseite) und alle Doppelseiten im Endformat ohne Beschnitt und Marken, 150 dpi, RGB. Der Vermerk „KORREKTURABZUG – nicht für den Druck“ mit Projektname, Datum und Seitenangabe steht in einem 8 mm hohen Streifen **unter** jeder Seite, nie über dem Inhalt. Der Prüfbericht wird wie beim Export erstellt (`"proof": true` im Bericht). Die Option wird nicht im Projekt gespeichert.

**Doppelseiten (Layflat):** Mit `"pageLayout": "spreads"` (UI: „Innenseiten → Doppelseiten“) enthält `<Name>-content.pdf` eine PDF-Seite pro aufgeschlagener Doppelseite: 1 rechts allein, dann 2|3, 4|5 … Endformat = 2 × Seitenbreite. Der Beschnitt liegt nur an den Außenkanten, nicht im Falz. Freie Hälften bleiben weiß. Der Prüfbericht nennt `pageLayout` und `contentPdfPageCount`.

**Pipeline**

1. **Layout:** Slots werden in mm umgerechnet. Bilder, die an den Seitenrand stoßen, werden automatisch in den Beschnitt verlängert. Texte bleiben immer im Endformat.
2. **Bilder:** EXIF-Drehung, Drehung/Spiegelung des Bildplatzes, Zuschnitt exakt wie im Editor (Zoom/Pan), Schwarzweiß/Sepia mit den Matrizen von CSS `grayscale(1)`/`sepia(1)`, Umrechnung nach sRGB (z. B. Display-P3 vom iPhone) und Verkleinerung auf die Ziel-Auflösung, ohne Hochrechnen (sharp).
3. **Rendering:** Chromium (Puppeteer) erzeugt das PDF, danach werden auf jeder Seite **TrimBox** und **BleedBox** gesetzt (pdf-lib). **Schriften:** Chromium bettet Webfonts als Type3-Schriften ein (manche Preflights warnen), über fontconfig gefundene Schriften dagegen als TrueType (CIDFontType2 mit `FontFile2`). Deshalb werden die @fontsource-Dateien beim Start des Browsers als TTF mit eindeutigem Namen in ein eigenes Verzeichnis geschrieben (`memoryink-fonts-<hash>` im Temp-Verzeichnis, Chromium bekommt `FONTCONFIG_FILE`) und im CSS zuerst per `local()` geladen; die eingebettete woff2-Datei bleibt Ersatz (z. B. ohne fontconfig unter macOS). Im PDF heißen die Schriften z. B. `Lato-Regular-latin` bzw. `Lato-Regular-latin-ext` (eine Schrift je Zeichensatz-Teil).
4. **Farbe (optional):** Neutrale Text- und Vektorfarben (Schwarz, Grau) werden vorher in Graustufen umgeschrieben, damit sie nur mit Schwarz (K) gedruckt werden statt als Vierfarbschwarz (`neutral-gray.ts`). Ghostscript wandelt alles nach CMYK um, mit dem Ausgabeprofil als OutputIntent → **PDF/X-1a:2001/2003** oder **PDF/X-3:2002** (PDF 1.3, Transparenzen reduziert, Schriften eingebettet) oder **PDF/X-4** (PDF 1.6, Transparenz bleibt erhalten; nur mit Ghostscript ≥ 10.05, sonst Fallback auf PDF/X-3 mit Hinweis im Bericht).
5. **Preflight:** effektive Bildauflösung, leere Bildplätze, Text zu nah am Rand bzw. am Bund (Werte siehe „Druckerei-Presets“), leere Textplätze (Hinweis), Schrift unter 6 pt, mehrfach verwendete Bilder (auch dieselbe Datei zweimal importiert, per SHA-256), ungerade Seitenzahl bzw. Seitenzahl gemäß Druckerei, fehlende Vorlagen, Rückentext. Die Prüfungen ohne Rendern stehen in `preflightProject` (core) und laufen auch live im Export-Schritt (Klick auf einen Eintrag öffnet die Seite im Editor). **Textüberlauf** wird beim Rendern in Chromium gemessen (`TEXT_OVERFLOW`) und im Editor live rot umrandet.

**Seitengeometrie:** MediaBox = Endformat + 2 × Beschnitt (+ 2 × 10 mm Rand für Schnittmarken, falls aktiviert). Die Schnittmarken liegen vollständig außerhalb des Beschnitts. Schnittmarken sind standardmäßig aus (`includeCropMarks: false`, auch in allen Druckerei-Presets): Fotobuch-Dienste erwarten genau Endformat + Beschnitt (z. B. 216 × 303 mm bei A4 und 3 mm).

**Links/rechts und Beschnitt am Bund:** Seite 1 liegt rechts, außer `project.pageSides: { page, side }` legt eine Seite anders fest (die übrigen wechseln in beide Richtungen ab) – gilt für Doppelseiten, Blättern, Bund, Hilfslinien, Prüfung und PDF. Mit `project.bindingBleed: false` haben Einzelseiten am Bund keinen Beschnitt: die PDF-Seite ist um einen Beschnitt schmaler, die TrimBox liegt abwechselnd am linken und rechten Rand.

**Masterseiten:** `project.masters` legen Hintergrund (Farbe, Bild mit Aufhellung), Seitenzahl und Buchtitel für viele Inhaltsseiten fest – für einen Bereich (`from`/`to`) oder nur für Seiten, die sie wählen (`page.masterId`, `null` = keine). Bei Überschneidungen gilt die spätere in der Liste. „Außen/innen“ richtet sich nach der Lage der Seite; verdeckt ein Foto die Stelle, entfallen Seitenzahl bzw. Titel. Logik in `packages/core/src/masters.ts`, gemeinsam für Editor und PDF.

**Umschlag:** Rückseite (optional, eigenes Layout) | Buchrücken | Vorderseite. Breite = 2 × Seitenbreite + Buchrücken. Die Rückenbreite wird aus Seitenzahl, Papier und Einband geschätzt oder manuell vorgegeben (`spineWidthMm`). Bei Hardcover wird statt des Beschnitts der Einschlag (`coverWrapMm`, z. B. 15 mm) verwendet. Rückentext wird ab 6 mm Rückenbreite gedruckt. Mit `project.coverSpread: true` ist der Umschlag **eine Fläche**: das Layout von `cover` bezieht sich auf den ganzen Umschlag (Rückseite + Rücken + Vorderseite, Endformat), Bilder laufen an allen Außenkanten in Beschnitt bzw. Einschlag; `backCover` bleibt im Projekt, wird aber weder angezeigt noch exportiert oder geprüft.

**Auf diesem Gerät:** Im Export-Schritt wählt „PDF erstellen“ zwischen Gerät und Server (`localStorage`, `memoryink:export-place`; ohne eigene Wahl: auf dem Gerät). Auf dem Gerät läuft derselbe Ablauf (`runExport`) in einem Web Worker (`packages/web/src/export/`): Schriften aus denselben @fontsource-Dateien, Bilder aus den Originalen in IndexedDB, zugeschnitten per Canvas nach derselben Rechnung wie auf dem Server (`image-plan.ts`). Es braucht weder Anmeldung noch Verbindung (Worker und Schriften liegen im Cache der App) und lädt nichts hoch; Originale synchronisierter Projekte, die nur als Vorschau da sind, werden vorher geladen, fehlende nennt der Prüfbericht. Unterschied zum Server-PDF: Chromium speichert die Bilder mit gröberer Farbauflösung (JPEG 4:2:0 statt 4:4:4), sichtbar höchstens an harten Farbkanten in Grafiken. Benötigt OffscreenCanvas im Worker (Safari ab 16.4).

CMYK und PDF/X entstehen auf dem Gerät mit Ghostscript als WebAssembly (`ghostscript-wasm.ts`, Paket [`@okathira/ghostpdl-wasm`](https://github.com/okathira/ghostpdl-wasm), AGPL 3.0) mit denselben Argumenten und demselben Profil (`ISOcoated_v2_eci.icc`, liegt mit Lizenztext in `packages/web/src/export/icc/`) wie auf dem Server. Beide Dateien (ca. 12 MB Download) holt erst der erste CMYK-Export, danach kommen sie aus dem Cache `export-print`. Ein- und Ausgabe laufen am Dateisystem von Emscripten vorbei, damit ein Buch nicht mehrfach im Speicher liegt (40 Seiten: 285 statt 700 MB Spitze). Beim Aktualisieren des Pakets `WASM_GS_VERSION` anpassen. Der Vergleich mit dem Server steht in `e2e/28-export-on-device.spec.ts` (CMYK braucht `GHOSTSCRIPT_PATH` und `MEMORYINK_TEST_CMYK_ICC`).

**Abbrechen:** Schließt der Client die Verbindung vor der Antwort (Button „Abbrechen“), bricht der Server den Export zwischen den Seiten ab (`ExportOptions.signal`, `ExportAbortedError`, HTTP 499) und schreibt keine PDFs mehr.

**PDF/X-4 (Stand 18. November 2026):** wird ab **Ghostscript 10.05** nativ erzeugt. Mit älteren Versionen gibt es den Fallback auf PDF/X-3:2002 und einen Hinweis `PDFX_VERSION_FALLBACK` im Prüfbericht. Die Version wird per `gs --version` erkannt (`supportsPdfXLevels()` in `packages/pdf-exporter/src/ghostscript.ts`).

| Ghostscript | PDF/X-1a | PDF/X-3 | PDF/X-4 |
|-------------|----------|---------|---------|
| 10.0.0 (bookworm), 10.02.1 (Ubuntu 24.04) | `-dPDFX` → PDF 1.3 | `-dPDFX` → PDF 1.3 | nicht möglich, `-dPDFX=4` bricht ab → Fallback X-3 |
| 10.05.1 (trixie) | `-dPDFX` → PDF 1.3 | `-dPDFX=3` → PDF 1.3 | `-dPDFX=4 -dCompatibilityLevel=1.6` → PDF 1.6 |

Geprüft mit Ghostscript 10.05.1 aus Debian trixie (`10.05.1~dfsg-1+deb13u3`, aus den .deb-Paketen nur entpackt, nicht installiert). Testdatei: CMYK-Konvertierung eines RGB-PDFs mit halbtransparenter Fläche (`/ca 0.5`), TrimBox und BleedBox.

- `-dPDFX=4` plus PDF/X-Definition (wie `PDFX_def.ps`, `GTS_PDFXVersion (PDF/X-4)`): PDF 1.6, `/ca 0.5` bleibt als ExtGState erhalten (keine Reduzierung), ausschließlich CMYK, OutputIntent `/GTS_PDFX` mit eingebettetem ICC-Profil, XMP mit `pdfxid:GTS_PDFXVersion="PDF/X-4"`, TrimBox/BleedBox bleiben erhalten.
- `-dPDFX=3`: liefert dasselbe wie der alte Schalter (PDF 1.3, Transparenz reduziert, OutputIntent, Boxen erhalten).
- `-dPDFX=1`: PDF 1.3 mit OutputIntent und `GTS_PDFXConformance`, **aber ohne TrimBox und BleedBox**. Für PDF/X-1a bleibt es deshalb auch unter 10.05 beim alten Schalter `-dPDFX`. Der liefert dort dasselbe wie unter 10.0/10.02, Boxen inklusive.
- Grenze `≥ 10.05` ist bewusst konservativ: 10.03 und 10.04 wurden nicht getestet.
- Nicht geprüft: eine formale Validierung mit einem PDF/X-Preflight (Acrobat, callas pdfToolbox). veraPDF prüft nur PDF/A, nicht PDF/X. Vor dem Einsatz bei einer Druckerei sollte ein Export einmal durch deren Preflight laufen. Testdateien und Checkliste dafür: [`docs/pdfx-pruefung.md`](./docs/pdfx-pruefung.md) (`node packages/pdf-exporter/scripts/pdfx-samples.mjs <Ordner>`).

Den Test dazu gibt es in `packages/pdf-exporter/src/ghostscript.test.ts` (und `export.integration.test.ts`). Je nach gefundener Version laufen die X-4-Tests oder die Fallback-Tests. Mit einer anderen Ghostscript-Version testen: `GHOSTSCRIPT_PATH=/pfad/zu/gs pnpm --filter @memoryink/pdf-exporter test`. Das Docker-Image der API (`packages/api/Dockerfile`) basiert auf `node:20-trixie-slim` und bringt damit Ghostscript 10.05 mit.

**Vergleichstest Editor = PDF:** `packages/pdf-exporter/src/render.integration.test.ts` exportiert eine Testseite (Bild mit vier Farbfeldern im Beschnitt, gezoomt/verschoben und mit „contain“, Text, Seitenfarbe), rendert sie mit Ghostscript bei 254 dpi (10 px/mm) und prüft Pixel gegen das Editor-Modell: Kanten der Farbfelder auf ±0,3 mm an der Stelle, die der Editor zeigt (`editorCoverWindow` in core, dieselbe Formel wie die CSS-Transformation im Editor), Bild im Beschnitt, Text nur im Textplatz, zentriert und in der Textfarbe, Seitenfarbe bis zur Beschnittkante, weißer Rand und Schnittmarken außerhalb des Beschnitts — für RGB und CMYK (PDF/X-3). Läuft nur mit Ghostscript (`GHOSTSCRIPT_PATH=… pnpm --filter @memoryink/pdf-exporter test`). Bilder mit `contain` werden wie im Editor im Bildplatz zentriert, nicht im um den Beschnitt erweiterten Rechteck.

**Voraussetzungen:** Chromium (wird von Puppeteer installiert) und für CMYK/PDF/X **Ghostscript ≥ 9.5**. Für verbindliche Fogra39-Farben das Profil `ISOcoated_v2_eci.icc` bereitstellen (siehe [`icc/README.md`](./icc/README.md)). Ohne das Profil wird das generische Ghostscript-Profil verwendet, und der Prüfbericht warnt davor.

### Export-API

```
GET  /export/presets                     — Druckerei-Presets und Papiersorten
POST /export                             — multipart: project, settings, templates (optional), images (<imageId>__<name>)
POST /projects/:id/export                — Export eines gespeicherten Projekts
GET  /tmp-exports/:sessionId/:filename   — Download (temporär, Standard 30 min, nur für den Nutzer des Exports)
GET  /exports/:id/:filename              — Download gespeicherter Projekt-Exporte
```

Ein abgebrochener Request (Client schließt die Verbindung) beendet den Export; die Antwort ist dann HTTP 499. Die Einstellungen werden serverseitig geprüft und begrenzt. Mit `"strict": true` bricht der Export bei Preflight-Fehlern mit HTTP 422 ab, ohne PDFs zu schreiben. Neue Felder: `safeMarginMm`, `gutterMarginMm` (0–50 mm) und `proof` (nur `true`); die Antwort enthält dann `downloadUrls.proof`.

## Druckerei-Presets

MemoryInk liefert vorkonfigurierte Presets für gängige Druckereien. Seitenzahl-Grenzen und Rückenbreiten sind **Richtwerte**. Maßgeblich sind immer die aktuellen Datenblätter der Druckerei.

| Preset | DPI | Farbraum | Beschnitt | PDF/X | Seiten |
|--------|-----|----------|-----------|-------|--------|
| **A4 hoch Hardcover 60 S. (200 g matt)** — Standard | 300 | CMYK (Fogra39) | 3 mm (Umschlag: 15 mm Einschlag) | PDF/X-4:2010 | gerade |
| Pixum | 300 | sRGB | 3 mm | — | 26–202, gerade |
| CEWE | 300 | sRGB | 3 mm (+15 mm Einschlag) | — | 26–178, gerade |
| dm Fotobuch | 300 | sRGB | 2 mm | — | 24–150, gerade |
| myposter | 300 | sRGB | 3 mm | — | 24–150, gerade |
| Professionelle Druckerei | 300 | CMYK (Fogra39) | 3 mm | PDF/X-1a:2003 | Vielfaches von 4 |
| Shutterfly | 300 | sRGB | 3 mm (+15 mm Einschlag) | — | 20–100, gerade |

**Standard für neue Bücher** ist „A4 hoch Hardcover 60 S.“ (Datenblatt eines bestellten Buchs): Alle mitgelieferten Designs sind A4 hoch (210 × 297 mm, Datenformat 216 × 303 mm), Innenteil 200 g matt, Sicherheitsabstand 5 mm, Export als PDF/X-4 mit Fogra39. Der Hardcover-Umschlag ist eine Doppelseite mit Deckeln von 215 × 302 mm (5 mm größer als die Seite, `coverPanelExtraMm`) und 15 mm Einschlag; der Rücken folgt der Seitenzahl (`spine`: 4 mm + 0,1 mm je Innenseite, bei 60 Seiten 10 mm, Fertigungstoleranz bis 10 %). Bei 60 Seiten ergibt das ein Endformat von (43 + 1) × 30,2 cm und ein Datenformat von (46 + 1) × 33,2 cm. Das Rückenmodell gilt nur, solange Papier und Einband zur Vorgabe passen, die Deckelzugabe, solange der Einband passt; ein manueller Rückenwert hat immer Vorrang. **Einschlag und Deckelzugabe unterscheiden sich zwischen Druckereien**: Beide lassen sich im Export-Schritt pro Projekt überschreiben (`coverWrapMm`, `coverPanelExtraMm`; Einschlag = (Datenformat − Endformat des Umschlags) / 2). Ohne Vorgabe gilt beim Hardcover der Beschnitt als Einschlag.

**Hilfslinien im Editor** („Hilfslinien“, nur Ansicht, nie im Export): Beschnitt (rot) und Sicherheitsabstand (blau) jeder Seite, auf Innenseiten der Bund (schraffiert). Umschlag und Rückseite zeigt der Editor in Druckgröße (Hardcover: Deckelgröße) mit dem gültigen Einschlag und seiner Herkunft („Druckerei-Vorgabe“, „eigener Wert“, „wie Beschnitt“); zum Rücken hin wächst der Sicherheitsabstand um die Fertigungstoleranz des Rückens (aufgerundet auf 0,5 mm). In der Doppelseiten-Ansicht steht der Rücken im Maßstab zwischen den Deckeln. Die Export-API selbst bleibt ohne Vorgabe beim RGB-PDF (`DEFAULT_EXPORT_SETTINGS`); die Web-App setzt für neue Projekte `NEW_PROJECT_EXPORT_SETTINGS`.

**Beschnitt, Rand und Bund einstellen** (Export-Schritt, „Ränder & Beschnitt“): Die Wahl eines Presets setzt den Beschnitt des Projekts auf den Wert der Druckerei; danach lässt er sich frei ändern (0–10 mm), weicht er vom Preset ab, erscheint ein Hinweis mit „Übernehmen“. Rand (Mindestabstand von Text zur Schnittkante, Standard 5 mm) und Bund (Abstand zur Bindung) kommen aus den Exporteinstellungen, sonst aus dem Preset (`safeMarginMm`, `gutterMarginMm` — bei den mitgelieferten Presets nicht gesetzt, weil die Druckereien dazu keine verbindlichen Werte veröffentlichen), sonst gilt: Rand 5 mm, Bund berechnet als Rand + 3 mm (Klebebindung) bzw. + 4 mm (Hardcover) + 20 % der Buchblockdicke (höchstens + 7 mm), auf 0,5 mm gerundet; bei Doppelseiten (Layflat) nur der Rand. Hilfslinien im Editor (Bund schraffiert auf der Innenseite: ungerade Seiten links, gerade rechts), Live-Prüfung und Prüfbericht verwenden dieselben Werte (`effectiveMargins` in core).

---

## Roadmap

Siehe [ROADMAP.md](./ROADMAP.md) für den detaillierten Entwicklungsplan. Verfahren und Entscheidungen der Cloud-Synchronisation: [docs/cloud-sync.md](./docs/cloud-sync.md).

## Contributing

Issues und Pull Requests sind willkommen!

1. Fork erstellen
2. Feature Branch: `git checkout -b feature/mein-feature`
3. Tests schreiben und sicherstellen dass `pnpm test` grün ist
4. Pull Request erstellen

## Lizenz

MemoryInk steht unter der [GNU Affero General Public License 3.0](./LICENSE) (oder später). Ausgenommen sind Teile anderer Urheber mit eigener Lizenz:

- Ghostscript als WebAssembly ([`@okathira/ghostpdl-wasm`](https://github.com/okathira/ghostpdl-wasm)): AGPL 3.0, © Artifex Software
- Farbprofil `ISOcoated_v2_eci.icc`: © Heidelberger Druckmaschinen AG, [eigene Bedingungen](./packages/web/src/export/icc/LICENSE.txt) (kostenlose, unveränderte Weitergabe zusammen mit dem Lizenztext)
- Schriften aus `@fontsource`: siehe die Lizenzdateien der Pakete
