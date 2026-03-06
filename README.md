# MemoryInk

Ein modernes Fotobuch-Erstellungstool mit automatischem Layout, Template-System und druckfertigem PDF-Export.

[![CI](https://github.com/tvyzqx/MemoryInk/actions/workflows/ci.yml/badge.svg)](https://github.com/tvyzqx/MemoryInk/actions/workflows/ci.yml)

## Features

- **Bilder importieren** — Drag & Drop, EXIF-Daten automatisch auslesen
- **Cloud-Import** — immich, Google Photos, Dropbox, WebDAV/iCloud
- **Intelligente Bildanalyse** — Qualitätsbewertung, Szenerkennung, Gesichtserkennung, Duplikat-Erkennung
- **Automatische Sortierung** — Nach Datum, Format, GPS, Kamera
- **Template-System** — Buch- und Seiten-Templates (JSON-basiert) mit visuellem Editor
- **Auto-Layout** — Bilder werden automatisch auf passende Slots verteilt
- **Visueller Editor** — Seiten bearbeiten, Zoom/Pan, Text inline, Drag & Drop
- **Druckfertiger PDF-Export** — Mit Beschnitt, Schnittmarken, CMYK, PDF/X-1a & PDF/X-4
- **Druckerei-Presets** — Pixum, CEWE, dm, Professionelle Druckereien (Fogra39)
- **PWA** — Offline-fähig, installierbar auf Desktop & Mobile
- **Lokale Speicherung** — IndexedDB, kein Cloud-Konto erforderlich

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

- Node.js 20+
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
POST   /projects           — Projekt erstellen
GET    /projects/:id       — Projekt laden
PATCH  /projects/:id       — Projekt aktualisieren
DELETE /projects/:id       — Projekt löschen
POST   /projects/:id/upload  — Bilder hochladen
POST   /projects/:id/export  — PDF exportieren
```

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

## Druckerei-Presets

MemoryInk liefert vorkonfigurierte Presets für gängige Druckereien:

| Preset | DPI | Farbraum | Beschnitt | PDF/X |
|--------|-----|----------|-----------|-------|
| Pixum | 300 | sRGB | 3 mm | — |
| CEWE | 300 | sRGB | 3 mm | — |
| dm Fotobuch | 300 | sRGB | 2 mm | — |
| myposter | 300 | sRGB | 3 mm | — |
| Professionelle Druckerei | 300 | CMYK (Fogra39) | 3 mm | PDF/X-1a:2003 |
| Shutterfly | 300 | sRGB | 3 mm | — |

---

## Roadmap

Siehe [ROADMAP.md](./ROADMAP.md) für den detaillierten Entwicklungsplan.

## Contributing

Issues und Pull Requests sind willkommen!

1. Fork erstellen
2. Feature Branch: `git checkout -b feature/mein-feature`
3. Tests schreiben und sicherstellen dass `pnpm test` grün ist
4. Pull Request erstellen

## Lizenz

MIT
