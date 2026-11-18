# MemoryInk

Ein modernes Fotobuch-Erstellungstool mit automatischem Layout, Template-System und druckfertigem PDF-Export.

[![CI](https://github.com/tvyzqx/MemoryInk/actions/workflows/ci.yml/badge.svg)](https://github.com/tvyzqx/MemoryInk/actions/workflows/ci.yml)

## Features

- **Bilder importieren** — Drag & Drop, EXIF-Daten automatisch auslesen
- **Cloud-Import** — immich, Google Photos, Dropbox, WebDAV/iCloud
- **Intelligente Bildanalyse** — Qualitätsbewertung, Szenerkennung, Gesichtserkennung, Duplikat-Erkennung
- **Automatische Sortierung** — Nach Datum, Format, GPS, Kamera
- **Template-System** — Buch- und Seiten-Templates (JSON-basiert) mit visuellem Editor
- **Auto-Layout** — chronologisch nach EXIF-Aufnahmedatum, Hoch-/Querformat passend zu den Slots, abwechslungsreiche Layouts, Cover mit Titel
- **Visueller Editor** — maßstabsgetreu wie im Druck: Cover, Rückseite und Seiten bearbeiten, Zoom/Pan, Text inline mit eingebetteten Schriften, Drag & Drop, effektive Bildauflösung (dpi) pro Bildplatz mit Warnung unter 200 dpi bzw. unter dem Mindestwert des gewählten Druckerei-Presets (z. B. 250 dpi für „Professionelle Druckerei“), einblendbare Hilfslinien für Beschnitt und Sicherheitsabstand (Taste G), Text-Toolbar mit vertikaler Ausrichtung und Zeilenabstand, Doppelseiten-Ansicht (Taste D)
- **Druckfertiger PDF-Export** — Innenteil + Umschlag (mit Buchrücken), Beschnitt, TrimBox/BleedBox, Schnittmarken, CMYK & PDF/X-1a/X-3/X-4 via Ghostscript (X-4 ab Ghostscript 10.05), Preflight-Prüfbericht
- **Druckerei-Presets** — Pixum, CEWE, dm, Professionelle Druckereien (Fogra39)
- **PWA** — Offline-fähig, installierbar auf Desktop & Mobile
- **Lokale Speicherung** — Projekte und Originalbilder in IndexedDB, „Zuletzt bearbeitet“ auf der Startseite, kein Cloud-Konto erforderlich
- **Schriften** — Playfair Display, Lato, Open Sans, Montserrat, Roboto (selbst gehostet, im PDF eingebettet)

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

### Docker

```bash
# Production
docker compose up -d

# Development mit Hot-Reload
docker compose -f docker-compose.dev.yml up
```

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
| `SESSION_SECRET` | Geheimer Schlüssel für Sessions | zufällig generiert |
| `UPLOAD_DIR` | Verzeichnis für Uploads | `./data/uploads` |
| `EXPORT_DIR` | Verzeichnis für Exports | `./data/exports` |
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

Koordinaten sind in Prozent (0–100) relativ zur Seitengröße ohne Beschnitt.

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

### Visueller Template-Editor

Der eingebaute Konva-Canvas-Editor erlaubt das Erstellen eigener Seiten-Templates per Drag & Drop und JSON-Export.

---

## API-Referenz

### Session

```
GET  /session          — Session-Status abfragen
POST /session          — Session starten { userId, displayName? }
PATCH /session         — Session-Daten aktualisieren
DELETE /session        — Session beenden (Logout)
```

### Projekte

```
GET    /projects           — Projekte auflisten
POST   /projects           — Projekt erstellen { name, bookTemplateId, size, bleed?, coverTemplateId?, backCoverTemplateId? }
GET    /projects/:id       — Projekt laden
PATCH  /projects/:id       — Projekt aktualisieren
DELETE /projects/:id       — Projekt löschen
PATCH  /projects/:id/cover       — Cover: Template und/oder Inhalt ändern { templateId?, content? }
PUT    /projects/:id/back-cover  — Rückseite anlegen bzw. ändern { templateId?, content? }
DELETE /projects/:id/back-cover  — Rückseite entfernen
POST   /projects/:id/pages       — Seite hinzufügen { templateId, position }
PATCH  /projects/:id/pages/:pageId — Seite ändern { templateId?, content? }
POST   /projects/:id/upload  — Bilder hochladen
POST   /projects/:id/export  — PDF exportieren
```

`GET /projects/:id` liefert `cover`, optional `backCover` und `pages` (nur Innenseiten; `pageCount` in der Liste zählt ebenfalls nur Innenseiten). Beim Template-Wechsel bleibt der Inhalt erhalten (wie im Editor). Template-IDs (`[A-Za-z0-9_-]`, max. 80) und Slot-Inhalte werden geprüft, ungültige Eingaben ergeben HTTP 400.

### Cloud-Importe

```
GET  /immich/status           — immich Verbindungsstatus
POST /immich/albums           — immich Alben auflisten
POST /immich/import           — immich Fotos importieren

GET  /google-photos/status    — Google Photos Status
GET  /google-photos/auth-url  — OAuth URL
GET  /google-photos/callback  — OAuth Callback
POST /google-photos/picker    — Picker-Session erstellen
```

---

## Druckfertiger Export

Der Export (`packages/pdf-exporter`) erzeugt pro Buch bis zu drei Dateien:

| Datei | Inhalt |
|-------|--------|
| `<Name>-content.pdf` | Alle Innenseiten im Endformat + Beschnitt |
| `<Name>-cover.pdf` | Umschlag als Druckbogen: Rückseite \| Buchrücken \| Vorderseite |
| `<Name>-report.json` | Prüfbericht (Preflight) mit Fehlern, Warnungen und Hinweisen |

**Doppelseiten (Layflat):** Mit `"pageLayout": "spreads"` (UI: „Innenseiten → Doppelseiten“) enthält `<Name>-content.pdf` eine PDF-Seite pro aufgeschlagener Doppelseite: 1 rechts allein, dann 2|3, 4|5 … Endformat = 2 × Seitenbreite. Der Beschnitt liegt nur an den Außenkanten, nicht im Falz. Freie Hälften bleiben weiß. Der Prüfbericht nennt `pageLayout` und `contentPdfPageCount`.

**Pipeline**

1. **Layout:** Slots werden in mm umgerechnet. Bilder, die an den Seitenrand stoßen, werden automatisch in den Beschnitt verlängert. Texte bleiben immer im Endformat.
2. **Bilder:** EXIF-Drehung, Zuschnitt exakt wie im Editor (Zoom/Pan), Umrechnung nach sRGB (z. B. Display-P3 vom iPhone) und Verkleinerung auf die Ziel-Auflösung, ohne Hochrechnen (sharp).
3. **Rendering:** Chromium (Puppeteer) erzeugt das PDF, danach werden auf jeder Seite **TrimBox** und **BleedBox** gesetzt (pdf-lib).
4. **Farbe (optional):** Ghostscript wandelt alles nach CMYK um, mit dem Ausgabeprofil als OutputIntent → **PDF/X-1a:2001/2003** oder **PDF/X-3:2002** (PDF 1.3, Transparenzen reduziert, Schriften eingebettet) oder **PDF/X-4** (PDF 1.6, Transparenz bleibt erhalten; nur mit Ghostscript ≥ 10.05, sonst Fallback auf PDF/X-3 mit Hinweis im Bericht).
5. **Preflight:** effektive Bildauflösung, leere Bildplätze, Text zu nah am Rand (< 5 mm), fehlende Vorlagen, Seitenzahl gemäß Druckerei, Rückentext.

**Seitengeometrie:** MediaBox = Endformat + 2 × Beschnitt (+ 2 × 10 mm Rand für Schnittmarken, falls aktiviert). Die Schnittmarken liegen vollständig außerhalb des Beschnitts.

**Umschlag:** Rückseite (optional, eigenes Layout) | Buchrücken | Vorderseite. Breite = 2 × Seitenbreite + Buchrücken. Die Rückenbreite wird aus Seitenzahl, Papier und Einband geschätzt oder manuell vorgegeben (`spineWidthMm`). Bei Hardcover wird statt des Beschnitts der Einschlag (`coverWrapMm`, z. B. 15 mm) verwendet. Rückentext wird ab 6 mm Rückenbreite gedruckt.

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
- Nicht geprüft: eine formale Validierung mit einem PDF/X-Preflight (Acrobat, callas pdfToolbox). veraPDF prüft nur PDF/A, nicht PDF/X. Vor dem Einsatz bei einer Druckerei sollte ein Export einmal durch deren Preflight laufen.

Den Test dazu gibt es in `packages/pdf-exporter/src/ghostscript.test.ts` (und `export.integration.test.ts`). Je nach gefundener Version laufen die X-4-Tests oder die Fallback-Tests. Mit einer anderen Ghostscript-Version testen: `GHOSTSCRIPT_PATH=/pfad/zu/gs pnpm --filter @memoryink/pdf-exporter test`. Das Docker-Image der API (`packages/api/Dockerfile`) basiert auf `node:20-trixie-slim` und bringt damit Ghostscript 10.05 mit.

**Voraussetzungen:** Chromium (wird von Puppeteer installiert) und für CMYK/PDF/X **Ghostscript ≥ 9.5**. Für verbindliche Fogra39-Farben das Profil `ISOcoated_v2_eci.icc` bereitstellen (siehe [`icc/README.md`](./icc/README.md)). Ohne das Profil wird das generische Ghostscript-Profil verwendet, und der Prüfbericht warnt davor.

### Export-API

```
GET  /export/presets                     — Druckerei-Presets und Papiersorten
POST /export                             — multipart: project, settings, templates (optional), images (<imageId>__<name>)
POST /projects/:id/export                — Export eines gespeicherten Projekts
GET  /tmp-exports/:sessionId/:filename   — Download (temporär, Standard 30 min)
GET  /exports/:id/:filename              — Download gespeicherter Projekt-Exporte
```

Die Einstellungen werden serverseitig geprüft und begrenzt. Mit `"strict": true` bricht der Export bei Preflight-Fehlern mit HTTP 422 ab, ohne PDFs zu schreiben.

## Druckerei-Presets

MemoryInk liefert vorkonfigurierte Presets für gängige Druckereien. Seitenzahl-Grenzen und Rückenbreiten sind **Richtwerte**. Maßgeblich sind immer die aktuellen Datenblätter der Druckerei.

| Preset | DPI | Farbraum | Beschnitt | PDF/X | Seiten |
|--------|-----|----------|-----------|-------|--------|
| Pixum | 300 | sRGB | 3 mm | — | 26–202, gerade |
| CEWE | 300 | sRGB | 3 mm (+15 mm Einschlag) | — | 26–178, gerade |
| dm Fotobuch | 300 | sRGB | 2 mm | — | 24–150, gerade |
| myposter | 300 | sRGB | 3 mm | — | 24–150, gerade |
| Professionelle Druckerei | 300 | CMYK (Fogra39) | 3 mm | PDF/X-1a:2003 | Vielfaches von 4 |
| Shutterfly | 300 | sRGB | 3 mm (+15 mm Einschlag) | — | 20–100, gerade |

---

## Roadmap

Siehe [ROADMAP.md](./ROADMAP.md) für den detaillierten Entwicklungsplan. Konzept für die optionale Cloud-Synchronisation: [docs/cloud-sync.md](./docs/cloud-sync.md).

## Contributing

Issues und Pull Requests sind willkommen!

1. Fork erstellen
2. Feature Branch: `git checkout -b feature/mein-feature`
3. Tests schreiben und sicherstellen dass `pnpm test` grün ist
4. Pull Request erstellen

## Lizenz

MIT
