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
- [x] Fastify API Server
- [x] PDF-Export serverseitig
- [x] Projekt-Persistenz (SQLite)
- [x] Session-Management

### 1.2 Editor Verbesserungen
- [x] Cover bearbeitbar (Bilder, Template, Text) + Rückseite
- [x] Bilder per Drag & Drop aus der Bildleiste auf Seiten ziehen
- [x] Seitenminiaturen in der Seitenliste
- [x] Gespeicherte Projekte wieder öffnen (IndexedDB, inkl. Bilder)
- [x] Auto-Layout über die Layout-Engine (chronologisch nach EXIF, ausrichtungsbewusst, abwechslungsreich)
- [x] Doppelseiten-Ansicht im Editor (Seite 1 rechts, dann 2|3 …; Umschlag als Rückseite | Rücken | Vorderseite), Taste D
- [x] Text-Toolbar: vertikale Ausrichtung, Zeilenabstand
- [x] Hilfslinien für Beschnitt und Sicherheitsabstand (5 mm), Taste G
- [x] Bildqualitäts-Warnung (effektive DPI) schon im Editor anzeigen (live, gleiche Berechnung wie der Export; Schwelle aus dem gewählten Druckerei-Preset)
- [x] Bild-Zoom und Pan innerhalb Slots
- [x] Text-Bearbeitung inline
- [x] Undo/Redo Funktionalität
- [x] Seiten per Drag & Drop umsortieren
- [x] Keyboard Shortcuts

### 1.3 Template-System
- [x] Mehr Seiten-Templates (10+)
- [x] Mehr Buch-Templates (5+)
- [x] Template-Kategorien (Hochzeit, Reise, Baby, etc.)
- [x] Template-Vorschau mit Beispielbildern

### 1.4 Editor-Ausbau (Auswahl vom 18. November 2026)
- [x] Bilder per Drag & Drop zwischen Bildplätzen verschieben bzw. tauschen (auch seitenübergreifend)
- [x] Seite duplizieren
- [x] Hintergrundfarbe pro Seite (Editor und PDF; Sync-Einheit `pageBackground`)
- [x] Bild pro Bildplatz drehen (90°), spiegeln, Schwarzweiß/Sepia (Editor per CSS, Export mit sharp; Felder `rotation`, `flipX`, `filter` am Bildplatz)
- [x] Einpassung pro Bildplatz („Füllen“/„Ganz zeigen“) und Zoom-Regler in der Bildleiste (Auswahl vom 18. November 2026, Nachtrag)
- [x] Mehrfachauswahl: im Seiten-Editor mehrere Bilder per Shift-/Strg-Klick gemeinsam bearbeiten; im Vorlagen-Editor mehrere Plätze wählen (Klick, Rahmen, Strg+A), verschieben, ausrichten, verteilen, gleich groß machen
- [x] Alte Seiten-API (`/projects/:id/pages`, `/cover`, `/back-cover`) speichert die Seitenfarbe (`pages.background`, Migration)
- [x] Vorlagen-Editor: Rückgängig/Wiederholen, Hilfslinien zum Einrasten an Seite und anderen Plätzen, Zeichenfläche im Seitenformat des Projekts (ohne Projekt wählbar)
- [x] Eigene Vorlagen: Bibliothek im Browser, Kopie im Projekt (`project.templates`, Sync-Einheit `template`, Export nutzt sie), „Layout anpassen…“ und „Speichern & auf Seite anwenden“ aus dem Seiten-Editor
- [x] Alte feingranulare Projekt-API entfernt (nur noch `/sync/projects` und `POST /projects/:id/export`; Migration löscht nie synchronisierte Projekte und die Tabellen `pages`/`images`)
- [x] Seiten-Editor: Zoom per Tastatur (+ / − / 0), Ausschnitt per Pfeiltasten, „Ausschnitt zentrieren“ in der Bildleiste, Zoom/Ausschnitt im Rückgängig-Verlauf
- [x] Eigene Vorlagen im automatischen Layout („Eigene Vorlagen mitverwenden“, Standard: alle; `extraAutoTemplates`)
- [x] Vorlagen-Editor: Plätze drehen (Drehgriff mit 15°-Raster, Gradfeld), Textstil-Voreinstellung pro Textplatz (mit Vorschau); API prüft Drehung und Textstil
- [x] Eigene Buch-Templates: Editor (Format, Beschnitt, Schriften, Farben, Titelseite, Seitenfolge), eingebaute als Kopie anpassen, aus dem offenen Projekt übernehmen, JSON-Export/-Import mit den benutzten eigenen Seitenvorlagen
- [x] Vorlagen-Bibliothek mit dem Konto synchronisieren: eigene Seitenvorlagen und Buch-Templates als ein Dokument pro Konto (`GET/PUT /sync/library`, Revision, Zusammenführen pro Vorlage, bei Konflikt Kopie „… (dieses Gerät)“), automatisch bei Anmeldung; im Konto-ZIP (`templates.json`), beim Import und bei der Übernahme der Daten von `local` (Auswahl vom 18. November 2026)
- [x] Vorlagen-Editor: Seitenfarbe und Satzspiegel-Rand pro Vorlage (Hilfslinie, Einrasten, „In Rand einpassen“); Buch-Template-Editor: Rückseite festlegen (`backCoverTemplateId`, „Layout generieren“ legt sie an)
- [x] Vorlagen-Bibliothek im Konto-Bereich verwalten („Eigene Vorlagen …“: Liste mit Bearbeiten/Löschen, Konflikt-Kopien mit `conflictOf` markiert, „Diese behalten“ legt die gewählte Fassung unter die ursprüngliche ID und biegt Verweise in Buch-Templates um; Auswahl vom 18. November 2026)
- [x] Eingebaute Buch-Templates mit Rückseite („Rückseite“ mit Bild und Text; „Layout generieren“ setzt ein unbenutztes, sonst das letzte Foto außer dem Titelfoto ein); „Rückseite entfernen“ im Editor
- [x] Klappentext-Vorschlag für die Rückseite: „Text vorschlagen“ in der Textleiste (Projektname, Aufnahmezeitraum aus EXIF, Umfang; vier Varianten, rückgängig machbar; Auswahl vom 18. November 2026)
- [x] Ablage „Zum Einsetzen“ für Fotos, die das Buch verlassen (Bildplatz geleert/ersetzt, Seite gelöscht, Layoutwechsel); Layoutwechsel übernimmt Fotos und Texte der Reihe nach in die neuen Plätze statt sie zu verbergen; `used` zählt nur sichtbare Bildplätze und wird auch beim Löschen von Seiten aktualisiert (Auswahl vom 18. November 2026)
- [ ] (zurückgestellt) Projekt mit Originalen als Datei sichern/öffnen, ohne Cloud

### 1.5 Zuverlässiger PDF-Export (Auswahl vom 18. November 2026)
- [x] PDF-Vergleichstest: exportiertes PDF mit Ghostscript rendern und Positionen/Farben von Bildern, Text und Beschnitt prüfen (`render.integration.test.ts`; Fund: `contain` am Rand saß 0,75 mm versetzt, Editor ignorierte `imageFit`)
- [x] Korrekturabzug (schnelles Proof-PDF, Vermerk in einer Fußzeile unter der Seite) und Blättervorschau des ganzen Buchs (Taste B)
- [x] Preflight erweitern: Text nah an Bund/Rand, leere Textplätze, doppelte Bilder, Schrift unter 6 pt, Seitenzahl passend zur Bindung (dazu: Rand/Bund/Beschnitt einstellbar, Live-Prüfung im Export-Schritt, Textüberlauf in Editor und PDF)
- [x] Schriften als TrueType statt Type3 einbetten (fontconfig + `local()`, auch in allen PDF/X-Varianten; `readFonts` meldet Name, Typ und Einbettung)
- [x] Externe PDF/X-Prüfung vorbereiten: Testdateien und Checkliste für Acrobat/pdfToolbox bzw. Druckerei ([docs/pdfx-pruefung.md](./docs/pdfx-pruefung.md), Skript `pdfx-samples.mjs`; dabei gefunden und behoben: schwarzer Text war Vierfarbschwarz)
- [ ] Externe Prüfung tatsächlich durchführen (Acrobat/pdfToolbox oder Datencheck einer Druckerei) und Ergebnis eintragen

### 1.6 Bedienung und Export-Komfort (Auswahl vom 19. November 2026)
- [x] Klick auf den Titel „MemoryInk“ (Handy: ⌂ bzw. „Zur Startseite“ im Bereich Ansicht) schließt das Projekt: sofort gespeichert, Startseite mit „Weiterbearbeiten“ oder neues Fotobuch
- [x] Importierte Fotos wieder entfernen (× auf dem Vorschaubild im Import und in der Bildleiste; platzierte Fotos nach Rückfrage auch von den Seiten; rückgängig machbar, Dateien werden beim Schließen/Öffnen gelöscht)
- [x] Prüfhinweise im Export ignorieren (`project.ignoredIssues`, synchronisiert, kein Rückgängig-Schritt), „Anzeigen“ und „Alle wieder prüfen“
- [x] Export: Laufzeit, Schätzung nach dem letzten Export auf dem Gerät, Fortschrittsbalken und „Abbrechen“ (der Server bricht ab, wenn die Verbindung geschlossen wird)
- [x] Umschlag als eine Fläche (`project.coverSpread`): Rückseite, Rücken und Vorderseite als ein Bogen gestalten, drei Umschlag-Layouts (Panorama, Panorama mit Titel, Foto vorne und hinten); Editor, Blättervorschau, Prüfung und PDF
- [x] Beschnitt: Schnittmarken standardmäßig aus (auch beim Wählen einer Druckerei), die PDF-Seite ist damit genau Endformat + eingestellter Beschnitt; Export-Zusammenfassung nennt die Größe. Vorher kamen 10 mm Rand für Schnittmarken dazu, beim Hardcover-Umschlag zusätzlich 15 mm Einschlag (≈ 2,5 cm)
- [x] Klick auf eine Seite in der Seitenleiste des Exports öffnet sie im Editor
- [x] Export auf dem Gerät (Web Worker) für „PDF (RGB)“ und Korrekturabzug, Auswahl „Auf dem Server“/„Auf diesem Gerät“
- [x] Export auf dem Gerät ohne Anmeldung und ohne Verbindung: Vorgabe ist das Gerät, sobald das Format dort möglich ist (Korrekturabzug immer), Schriften liegen im Cache der App
- [ ] Export auf dem Gerät: CMYK und PDF/X mit Ghostscript als WebAssembly; Hinweise zu Download-Größe, großen Büchern auf dem Handy und AGPL

---

## Phase 2: Erweiterte Features

### 2.1 Intelligente Bildauswahl
- [x] Gesichtserkennung (face-api.js / TensorFlow.js)
- [x] Szenen-Erkennung (Landschaft, Portrait, etc.)
- [x] Qualitätsbewertung (Schärfe, Belichtung)
- [x] Duplikat-Erkennung
- [x] Automatische Highlights auswählen

### 2.2 Cloud-Integration
- [x] immich API Integration
- [x] Google Photos API
- [x] Dropbox Integration
- [x] iCloud Photos (via WebDAV)
- [x] Album/Ordner-Auswahl (immich-Album mit Einzelauswahl, WebDAV-Ordner mit Unterordnern; alle Dienste laden die Originale in IndexedDB, Projektname aus Album/Ordner; Auswahl vom 18. November 2026)
- [x] immich-Suche über die ganze Bibliothek (Bildinhalt, Text, Zeitraum, Ort, Personen, Album, Favoriten) und fester API-Key im Konto (19. November 2026)
- [x] Konto im Kopfbereich: Anmelden/Abmelden, Anmeldelink mit QR-Code für weitere Geräte, Anmeldung 1 Jahr gleitend (19. November 2026)

### 2.3 Export-Erweiterungen
- [x] CMYK-Farbprofil-Unterstützung
- [x] PDF/X-1a, PDF/X-3 und PDF/X-4 (X-4 ab Ghostscript 10.05, sonst Fallback auf X-3)
- [x] Cover-Spine Berechnung (basierend auf Seitenzahl)
- [x] Verschiedene Druckerei-Presets
- [x] Echter Export-Pfad: Bilder eingebettet, Zuschnitt wie im Editor, Beschnitt-Verlängerung
- [x] TrimBox/BleedBox, Schnittmarken außerhalb des Beschnitts
- [x] Umschlag als Druckbogen (Rückseite | Rücken | Vorderseite) inkl. Hardcover-Einschlag
- [x] CMYK & PDF/X-1a / PDF/X-3 via Ghostscript (OutputIntent mit ICC-Profil)
- [x] Preflight-Prüfbericht (Auflösung, leere Slots, Sicherheitsabstand, Seitenzahl)
- [x] PDF/X-4 nativ mit Ghostscript ≥ 10.05 (`-dPDFX=4`, PDF 1.6, Live-Transparenz), Docker-Image auf trixie umgestellt (siehe README „PDF/X-4“)
- [ ] PDF/X-4-Ausgabe einmal mit einem externen Preflight (Acrobat/pdfToolbox bzw. Druckerei) validieren
- [x] Rückseite des Umschlags gestaltbar (eigenes Template)
- [x] Doppelseiten-Export (Spreads) für Layflat-Bindung (1 | 2–3 | …, Beschnitt nur außen)
- [x] Schriften selbst gehostet (@fontsource) und ins PDF eingebettet
- [x] Editor maßstabsgetreu (Seitenformat, Schriftgröße in pt, gleiche Ausrichtung wie im PDF)
- [ ] Direkte Bestellung bei Druckereien (API)

---

## Phase 3: Template Builder

### 3.1 Visueller Template-Editor
- [x] Drag & Drop Slot-Erstellung
- [x] Slot-Größe und Position anpassen
- [x] Grid/Snap Funktionalität
- [x] Template-Vorschau
- [x] Export/Import von Templates

### 3.2 Template-Marketplace
- [x] Template-Sharing
- [ ] Community Templates
- [ ] Premium Templates

---

## Phase 4: Produktreife

### 4.1 Benutzerkonten
- [ ] Registrierung/Login
- [x] Projekt-Speicherung in Cloud (Verfahren und Entscheidungen: [docs/cloud-sync.md](./docs/cloud-sync.md))
  - [x] Etappe 1: API absichern (`MEMORYINK_AUTH=token|proxy`, Nutzer-CLI, Besitzer pro Projekt, persistente Sitzungen, CSRF/CORS, Login-Dialog vor dem Export)
  - [x] Etappe 2: Bilder mit Hash, IndexedDB v2, `/sync/blobs/*`
  - [x] Etappe 3: Dokument-Sync mit Revisionen
  - [x] Etappe 4: Drei-Wege-Zusammenführen pro Einheit
  - [x] Etappe 5: Zweites Gerät (Vorschauen, Offline, Überall löschen, Server-Export)
  - [x] Etappe 6: Betrieb (Aufräumjob, Kontingent, Konto exportieren/löschen, `/metrics`)
  - [x] Konto-ZIP wieder einspielen (Web und `memoryink user import`)
  - [ ] OIDC-Anmeldung
- [ ] Projekt-Sharing

### 4.2 Mobile App
- [x] Responsive Web-Design
- [x] PWA Support
- [ ] Native App (React Native / Capacitor)

### 4.3 Business Features
- [ ] Abomodell / Preisgestaltung
- [ ] Druckerei-Partnerschaften
- [ ] White-Label Lösung

---

## Technische Schulden

- [x] Unit Tests für alle Packages
- [x] E2E Tests (Playwright)
- [x] CI/CD Pipeline (GitHub Actions)
- [x] Docker Setup
- [x] Dokumentation verbessern
- [x] Performance-Optimierung (große Bildmengen)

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
