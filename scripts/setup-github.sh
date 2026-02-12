#!/bin/bash
# Setup GitHub Labels und Issues für MemoryInk
# Ausführen: ./scripts/setup-github.sh

set -e

REPO="tvyzqx/MemoryInk"

echo "=== MemoryInk GitHub Setup ==="
echo ""

# Check gh auth
if ! gh auth status &>/dev/null; then
    echo "GitHub CLI nicht authentifiziert."
    echo "Bitte ausführen: gh auth login"
    exit 1
fi

echo "1. Erstelle Labels..."

# Labels aus JSON erstellen
create_label() {
    local name="$1"
    local color="$2"
    local desc="$3"
    gh label create "$name" --color "$color" --description "$desc" -R "$REPO" 2>/dev/null || \
    gh label edit "$name" --color "$color" --description "$desc" -R "$REPO" 2>/dev/null || true
}

# Priority Labels
create_label "priority: critical" "b60205" "Muss sofort behoben werden"
create_label "priority: high" "d93f0b" "Wichtig, zeitnah bearbeiten"
create_label "priority: medium" "fbca04" "Normale Priorität"
create_label "priority: low" "0e8a16" "Nice to have"

# Area Labels
create_label "area: core" "1d76db" "Core Package (Types, Utilities)"
create_label "area: image-analyzer" "1d76db" "Image Analyzer Package"
create_label "area: layout-engine" "1d76db" "Layout Engine Package"
create_label "area: pdf-exporter" "1d76db" "PDF Exporter Package"
create_label "area: web" "1d76db" "Web Frontend"
create_label "area: templates" "1d76db" "Template System"
create_label "area: api" "1d76db" "Backend API"

# Phase Labels
create_label "phase: 1" "c5def5" "Phase 1: Core Verbesserungen"
create_label "phase: 2" "c5def5" "Phase 2: Erweiterte Features"
create_label "phase: 3" "c5def5" "Phase 3: Template Builder"
create_label "phase: 4" "c5def5" "Phase 4: Produktreife"

# Status Labels
create_label "in-progress" "fbca04" "Wird gerade bearbeitet"
create_label "blocked" "000000" "Blockiert durch andere Issues"
create_label "tech-debt" "e99695" "Technische Schulden"

echo "Labels erstellt!"
echo ""
echo "2. Erstelle Issues..."

# Phase 1 Issues
gh issue create -R "$REPO" \
    --title "Backend API Server implementieren" \
    --body "Express/Fastify API Server für:
- PDF-Export serverseitig
- Projekt-Persistenz
- Session-Management

### Tasks
- [ ] Express/Fastify Setup
- [ ] API Routes definieren
- [ ] Projekt CRUD Endpoints
- [ ] PDF Export Endpoint" \
    --label "enhancement" --label "phase: 1" --label "area: api" --label "priority: high"

gh issue create -R "$REPO" \
    --title "Bild-Zoom und Pan innerhalb Slots" \
    --body "Im Editor soll man Bilder innerhalb eines Slots zoomen und verschieben können.

### Anforderungen
- Mausrad zum Zoomen
- Drag zum Verschieben
- Reset-Button
- Zoom-Level Anzeige" \
    --label "enhancement" --label "phase: 1" --label "area: web" --label "priority: medium"

gh issue create -R "$REPO" \
    --title "Text-Bearbeitung inline" \
    --body "Text-Slots sollen direkt im Editor bearbeitbar sein (Doppelklick).

### Anforderungen
- Inline Text-Editing
- Schriftart-Auswahl
- Schriftgröße
- Farbe
- Ausrichtung" \
    --label "enhancement" --label "phase: 1" --label "area: web" --label "priority: medium"

gh issue create -R "$REPO" \
    --title "Undo/Redo Funktionalität" \
    --body "Alle Änderungen im Editor sollen rückgängig gemacht werden können.

### Tasks
- [ ] History Stack implementieren
- [ ] Undo (Ctrl+Z)
- [ ] Redo (Ctrl+Shift+Z)
- [ ] History-Limit (z.B. 50 Schritte)" \
    --label "enhancement" --label "phase: 1" --label "area: web" --label "priority: medium"

gh issue create -R "$REPO" \
    --title "Seiten per Drag & Drop umsortieren" \
    --body "In der Seitenleiste sollen Seiten per Drag & Drop umsortiert werden können." \
    --label "enhancement" --label "phase: 1" --label "area: web" --label "priority: low"

gh issue create -R "$REPO" \
    --title "Keyboard Shortcuts" \
    --body "Wichtige Aktionen per Tastatur ausführen.

### Shortcuts
- [ ] Ctrl+S: Speichern
- [ ] Ctrl+Z: Undo
- [ ] Ctrl+Shift+Z: Redo
- [ ] Delete: Ausgewähltes Element löschen
- [ ] Pfeiltasten: Zwischen Seiten navigieren
- [ ] Ctrl+E: Exportieren" \
    --label "enhancement" --label "phase: 1" --label "area: web" --label "priority: low"

gh issue create -R "$REPO" \
    --title "Mehr Seiten-Templates erstellen (10+)" \
    --body "Weitere Seiten-Templates für mehr Vielfalt.

### Ideen
- 3x3 Grid
- 1 groß oben, 3 klein unten
- Collage-Style
- Mit Textbereich
- Panorama (2 Seiten)" \
    --label "enhancement" --label "phase: 1" --label "area: templates" --label "priority: medium"

gh issue create -R "$REPO" \
    --title "Mehr Buch-Templates erstellen (5+)" \
    --body "Weitere Buch-Templates für verschiedene Anlässe.

### Ideen
- Hochzeit
- Baby/Kinder
- Jahrbuch
- Portfolio
- Kochbuch" \
    --label "enhancement" --label "phase: 1" --label "area: templates" --label "priority: medium"

# Phase 2 Issues
gh issue create -R "$REPO" \
    --title "immich API Integration" \
    --body "Fotos direkt aus immich laden statt hochzuladen.

### Anforderungen
- immich API Anbindung
- Album-Auswahl
- Thumbnail-Loading
- Original-Bilder für Export laden

### Links
- [immich API Docs](https://immich.app/docs/api/)" \
    --label "enhancement" --label "phase: 2" --label "area: api" --label "priority: high"

gh issue create -R "$REPO" \
    --title "Google Photos API Integration" \
    --body "Fotos aus Google Photos laden.

### Anforderungen
- OAuth2 Authentifizierung
- Album-Auswahl
- Foto-Import" \
    --label "enhancement" --label "phase: 2" --label "area: api" --label "priority: medium"

gh issue create -R "$REPO" \
    --title "Gesichtserkennung für Gruppierung" \
    --body "Bilder automatisch nach erkannten Gesichtern gruppieren.

### Technologie-Optionen
- face-api.js
- TensorFlow.js
- Server-side mit Python

### Features
- Gesichter erkennen
- Gleiche Personen gruppieren
- Nach Person filtern" \
    --label "enhancement" --label "phase: 2" --label "area: image-analyzer" --label "priority: medium"

gh issue create -R "$REPO" \
    --title "Szenen-Erkennung" \
    --body "Bilder automatisch nach Szenen kategorisieren (Landschaft, Portrait, Indoor, etc.)

### Kategorien
- Landschaft
- Portrait
- Gruppe
- Indoor
- Nacht
- Essen
- Architektur" \
    --label "enhancement" --label "phase: 2" --label "area: image-analyzer" --label "priority: low"

gh issue create -R "$REPO" \
    --title "Bildqualitäts-Bewertung" \
    --body "Automatische Bewertung der Bildqualität.

### Kriterien
- Schärfe
- Belichtung
- Rauschen
- Komposition (Rule of Thirds)" \
    --label "enhancement" --label "phase: 2" --label "area: image-analyzer" --label "priority: low"

gh issue create -R "$REPO" \
    --title "CMYK Farbprofil-Unterstützung" \
    --body "Für professionellen Druck CMYK-Konvertierung.

### Tasks
- [ ] ICC-Profile einbinden
- [ ] sRGB → CMYK Konvertierung
- [ ] Farbprofil-Auswahl im Export-Dialog" \
    --label "enhancement" --label "phase: 2" --label "area: pdf-exporter" --label "priority: medium"

gh issue create -R "$REPO" \
    --title "Cover-Spine Berechnung" \
    --body "Buchrücken automatisch basierend auf Seitenzahl berechnen.

### Formel
Spine = Seitenzahl × Papierdicke + Coverdicke" \
    --label "enhancement" --label "phase: 2" --label "area: pdf-exporter" --label "priority: medium"

# Phase 3 Issues
gh issue create -R "$REPO" \
    --title "Visueller Template-Editor" \
    --body "Templates im Browser erstellen und bearbeiten.

### Features
- Drag & Drop Slot-Erstellung
- Slot-Größe und Position anpassen
- Grid/Snap Funktionalität
- Live-Vorschau
- Export als JSON" \
    --label "enhancement" --label "phase: 3" --label "area: web" --label "priority: medium"

# Tech Debt
gh issue create -R "$REPO" \
    --title "Unit Tests für alle Packages" \
    --body "Vitest Tests für alle Packages implementieren.

### Packages
- [ ] @memoryink/core
- [ ] @memoryink/image-analyzer
- [ ] @memoryink/layout-engine
- [ ] @memoryink/pdf-exporter" \
    --label "tech-debt" --label "priority: high"

gh issue create -R "$REPO" \
    --title "E2E Tests mit Playwright" \
    --body "End-to-End Tests für kritische User Flows.

### Test Cases
- [ ] Bilder importieren
- [ ] Template auswählen
- [ ] Layout generieren
- [ ] Seiten bearbeiten
- [ ] PDF exportieren" \
    --label "tech-debt" --label "priority: medium"

gh issue create -R "$REPO" \
    --title "CI/CD Pipeline (GitHub Actions)" \
    --body "Automatische Builds und Tests.

### Workflows
- [ ] Build on PR
- [ ] Run Tests
- [ ] Lint
- [ ] Deploy Preview (Vercel/Netlify)" \
    --label "tech-debt" --label "priority: high"

gh issue create -R "$REPO" \
    --title "Docker Setup" \
    --body "Docker und Docker Compose für lokale Entwicklung und Deployment.

### Tasks
- [ ] Dockerfile für API
- [ ] Dockerfile für Web
- [ ] docker-compose.yml
- [ ] Development Setup Anleitung" \
    --label "tech-debt" --label "priority: medium"

echo ""
echo "=== Setup abgeschlossen! ==="
echo "Erstellt: Labels + Issues"
echo ""
echo "Repository: https://github.com/$REPO"
echo "Issues: https://github.com/$REPO/issues"
