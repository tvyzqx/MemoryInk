# MemoryInk

Ein modernes Fotobuch-Erstellungstool mit automatischem Layout, Template-System und druckfertigem PDF-Export.

## Features

- **Bilder importieren** - Drag & Drop, EXIF-Daten automatisch auslesen
- **Automatische Sortierung** - Nach Datum, Format, GPS, Kamera
- **Template-System** - Buch- und Seiten-Templates (JSON-basiert)
- **Auto-Layout** - Bilder werden automatisch auf passende Slots verteilt
- **Visueller Editor** - Seiten bearbeiten, Templates wechseln
- **Druckfertiger PDF-Export** - Mit Beschnitt, Schnittmarken, PDF/X

## Projektstruktur

```
memoryink/
├── packages/
│   ├── core/              # Shared Types & Utilities
│   ├── image-analyzer/    # EXIF, Sortierung, Gruppierung
│   ├── layout-engine/     # Auto-Layout Generator
│   ├── pdf-exporter/      # PDF-Export (Puppeteer)
│   └── web/               # React Frontend (Vite)
├── templates/
│   ├── books/             # Buch-Templates
│   └── pages/             # Seiten-Templates
└── docs/                  # Dokumentation
```

## Schnellstart

```bash
# Dependencies installieren
pnpm install

# Development Server starten
pnpm dev

# Oder nur Web-App mit Netzwerkzugriff
cd packages/web && pnpm dev --host 0.0.0.0
```

## Tech Stack

| Komponente | Technologie |
|------------|-------------|
| Frontend | React 19, TypeScript, Vite |
| State Management | Zustand |
| Canvas Editor | Konva.js |
| PDF Export | Puppeteer |
| Bildverarbeitung | Sharp |
| Monorepo | pnpm Workspaces |

## Roadmap

Siehe [ROADMAP.md](./ROADMAP.md) für geplante Features.

## Contributing

Issues und Pull Requests sind willkommen! Siehe [GitHub Issues](https://github.com/tvyzqx/MemoryInk/issues).
