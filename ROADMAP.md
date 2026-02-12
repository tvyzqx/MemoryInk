# MemoryInk Roadmap

## Aktueller Status

### MVP (v0.1) - Abgeschlossen
- [x] Projektstruktur (Monorepo mit pnpm)
- [x] Core Types und Utilities
- [x] Image-Analyzer (EXIF, Sortierung, Gruppierung)
- [x] Layout-Engine (Auto-Layout)
- [x] PDF-Exporter (Beschnitt, Schnittmarken)
- [x] Web-UI Grundgerüst (React + Vite)
- [x] Template-System (JSON-basiert)
- [x] 6 Seiten-Templates, 2 Buch-Templates

---

## Phase 1: Core Verbesserungen

### 1.1 Backend/API
- [ ] Express/Fastify API Server
- [ ] PDF-Export serverseitig (statt Client)
- [ ] Projekt-Persistenz (SQLite/PostgreSQL)
- [ ] Session-Management

### 1.2 Editor Verbesserungen
- [ ] Bild-Zoom und Pan innerhalb Slots
- [ ] Text-Bearbeitung inline
- [ ] Undo/Redo Funktionalität
- [ ] Seiten per Drag & Drop umsortieren
- [ ] Keyboard Shortcuts

### 1.3 Template-System
- [ ] Mehr Seiten-Templates (10+)
- [ ] Mehr Buch-Templates (5+)
- [ ] Template-Kategorien (Hochzeit, Reise, Baby, etc.)
- [ ] Template-Vorschau mit Beispielbildern

---

## Phase 2: Erweiterte Features

### 2.1 Intelligente Bildauswahl
- [ ] Gesichtserkennung (face-api.js / TensorFlow.js)
- [ ] Szenen-Erkennung (Landschaft, Portrait, etc.)
- [ ] Qualitätsbewertung (Schärfe, Belichtung)
- [ ] Duplikat-Erkennung
- [ ] Automatische Highlights auswählen

### 2.2 Cloud-Integration
- [ ] immich API Integration
- [ ] Google Photos API
- [ ] Dropbox Integration
- [ ] iCloud Photos (via WebDAV)
- [ ] Album/Ordner-Auswahl

### 2.3 Export-Erweiterungen
- [ ] CMYK-Farbprofil-Unterstützung
- [ ] PDF/X-1a und PDF/X-4 vollständig
- [ ] Cover-Spine Berechnung (basierend auf Seitenzahl)
- [ ] Verschiedene Druckerei-Presets
- [ ] Direkte Bestellung bei Druckereien (API)

---

## Phase 3: Template Builder

### 3.1 Visueller Template-Editor
- [ ] Drag & Drop Slot-Erstellung
- [ ] Slot-Größe und Position anpassen
- [ ] Grid/Snap Funktionalität
- [ ] Template-Vorschau
- [ ] Export/Import von Templates

### 3.2 Template-Marketplace
- [ ] Template-Sharing
- [ ] Community Templates
- [ ] Premium Templates

---

## Phase 4: Produktreife

### 4.1 Benutzerkonten
- [ ] Registrierung/Login
- [ ] Projekt-Speicherung in Cloud
- [ ] Projekt-Sharing

### 4.2 Mobile App
- [ ] Responsive Web-Design
- [ ] PWA Support
- [ ] Native App (React Native / Capacitor)

### 4.3 Business Features
- [ ] Abomodell / Preisgestaltung
- [ ] Druckerei-Partnerschaften
- [ ] White-Label Lösung

---

## Technische Schulden

- [ ] Unit Tests für alle Packages
- [ ] E2E Tests (Playwright)
- [ ] CI/CD Pipeline (GitHub Actions)
- [ ] Docker Setup
- [ ] Dokumentation verbessern
- [ ] Performance-Optimierung (große Bildmengen)

---

## Versionsziele

| Version | Ziel | Status |
|---------|------|--------|
| v0.1 | MVP - Grundfunktionalität | ✅ |
| v0.2 | Backend API + Editor Verbesserungen | 🔜 |
| v0.3 | Cloud-Integration (immich) | 📋 |
| v0.4 | Intelligente Bildauswahl | 📋 |
| v0.5 | Template Builder | 📋 |
| v1.0 | Produktreife | 📋 |
