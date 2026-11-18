# Externe PDF/X-Prüfung — Testdateien und Checkliste

Stand: 18. November 2026. Auf dem Entwicklungsserver gibt es weder Acrobat Pro noch callas pdfToolbox; veraPDF prüft nur PDF/A. Die PDF/X-Ausgabe von MemoryInk ist deshalb bisher nur mit Ghostscript selbst und den eigenen Tests geprüft (README, „PDF/X-4“). Diese Anleitung beschreibt, wie ein Export einmal **extern** geprüft wird und was zurückgemeldet werden soll.

## 1. Testdateien erzeugen

```bash
pnpm build
# Ghostscript ≥ 10.05 für echtes PDF/X-4; für verbindliche Farben das Fogra39-Profil setzen
MEMORYINK_CMYK_ICC=/pfad/ISOcoated_v2_eci.icc GHOSTSCRIPT_PATH=/pfad/zu/gs \
  node packages/pdf-exporter/scripts/pdfx-samples.mjs ./pdfx-samples
```

Das Skript baut ein Testbuch (210 × 210 mm, 3 mm Beschnitt, 26 Innenseiten, Umschlag mit gestalteter Rückseite) mit allem, was in Fotobüchern vorkommt: randabfallende Fotos, Bild mit `contain`, Zoom/Pan, Schwarzweiß/Sepia, 8-pt-Fließtext in Schwarz, farbiger Text auf Farbfläche, Seitenfarben, Rückentext. Es schreibt sechs Varianten:

| Ordner | Inhalt | Wofür |
|--------|--------|-------|
| `1-rgb` | sRGB-PDF, Umschlag + Innenteil | Fotobuch-Dienste (Pixum, CEWE, dm …) |
| `2-pdfx1a` | PDF/X-1a:2001, CMYK, ohne Transparenz | klassische Offset-Druckereien |
| `3-pdfx3` | PDF/X-3:2002 | Druckereien mit Farbmanagement |
| `4-pdfx4` | PDF/X-4:2010 (PDF 1.6) | aktueller Standard |
| `5-pdfx4-layflat` | PDF/X-4, Doppelseiten, Hardcover mit 15 mm Einschlag | Layflat-Bindung |
| `6-korrekturabzug` | Korrekturabzug (RGB, 150 dpi) | nur zur Ansicht — darf **nicht** als PDF/X durchgehen |

`PRUEFPROTOKOLL.md` im Ausgabeordner hält fest, was lokal geprüft wurde: Ghostscript-Version, verwendetes Profil (Warnung beim generischen Ersatzprofil), PDF-Version, MediaBox/TrimBox/BleedBox, `GTS_PDFXVersion`, eingebettete Schriften, DeviceRGB/OutputIntent und die mittlere Farbdeckung pro Seite (Ghostscript `inkcov`).

**Profil und Werkzeuge ohne Paketverwaltung** (so auf dem Entwicklungsserver eingerichtet, 18. November 2026):

```bash
# Fogra39-Profil der ECI (ISO Coated v2; ECI_Offset_2009 enthält auch die 300-%-Variante)
mkdir -p /tmp/mi-tools/icc && curl -L -o /tmp/mi-tools/eci.zip https://eci.org/lib/exe/eci_offset_2009.zip
unzip -j /tmp/mi-tools/eci.zip 'ECI_Offset_2009/ISOcoated_v2_eci.icc' 'ECI_Offset_2009/ISOcoated_v2_300_eci.icc' -d /tmp/mi-tools/icc
# qpdf als Einzeldatei (Strukturprüfung, kein PDF/X-Preflight)
curl -L -o /tmp/mi-tools/qpdf.zip https://github.com/qpdf/qpdf/releases/download/v12.4.2/qpdf-12.4.2-bin-linux-x86_64.zip
unzip /tmp/mi-tools/qpdf.zip -d /tmp/mi-tools/qpdf   # → /tmp/mi-tools/qpdf/bin/qpdf --check <datei.pdf>
```

Ein echter PDF/X-Preflight unter Linux ist nur mit **callas pdfToolbox CLI** möglich (kommerziell; Download und Testlizenz nach Anmeldung bei callas). Acrobat Pro und PitStop gibt es nicht für Linux.

**Wichtig:** Ohne `MEMORYINK_CMYK_ICC` verwendet Ghostscript sein generisches CMYK-Profil (`default_cmyk.icc`). Die Dateien sind dann formal PDF/X, die Farben aber nicht auf Fogra39 abgestimmt, und der OutputIntent nennt das generische Profil. Für die externe Prüfung immer mit dem echten Profil erzeugen.

## 2. Prüfen

### Acrobat Pro (Werkzeuge → Druckproduktion → Preflight)

1. Profil **„PDF/X-1a:2001 erfüllen“** auf `2-pdfx1a/*.pdf`, **„PDF/X-3:2002 erfüllen“** auf `3-pdfx3`, **„PDF/X-4 erfüllen“** auf `4-pdfx4` und `5-pdfx4-layflat` anwenden — jeweils Umschlag und Innenteil. Bei „Erfüllen“-Profilen **nur prüfen, nicht korrigieren** (kein „Analysieren und korrigieren“), sonst wird die Datei verändert.
2. Danach das Profil **„Digitaldruck (Farbe)“** bzw. **„Bogenoffset (CMYK)“** zur reinen Analyse (Gesamtfarbauftrag, Bildauflösung, Haarlinien).
3. Bericht als PDF speichern (Preflight → Optionen → „Bericht erstellen“).
4. Ausgabevorschau (Druckproduktion → Ausgabevorschau): „Gesamtfarbauftrag“ auf 300 % (bzw. Wert der Druckerei) stellen und die dunklen Bildstellen und den 8-pt-Text ansehen; Farbauszug „Black“ allein einblenden — schwarzer Text muss vollständig darin erscheinen, in Cyan/Magenta/Gelb darf er fehlen.

### callas pdfToolbox / PitStop

Profile „PDF/X-1a:2001“, „PDF/X-3:2002“, „PDF/X-4“ (Prüfen ohne Korrektur), danach „Digitaldruck“ bzw. die Profile der Druckerei. Bericht als PDF.

### Druckerei

Viele Druckereien haben einen kostenlosen Upload-Check (Datencheck). Am besten `4-pdfx4` (oder die von der Druckerei verlangte Variante) mit dem passenden Format hochladen und den Prüfbericht speichern. Bei Fotobuch-Diensten (RGB) `1-rgb` verwenden.

## 3. Checkliste

| # | Prüfpunkt | Erwartung | Varianten |
|---|-----------|-----------|-----------|
| 1 | PDF/X-Konformität laut Preflight | keine Fehler | 2–5 |
| 2 | PDF-Version | X-1a/X-3: 1.3, X-4: 1.6 | 2–5 |
| 3 | OutputIntent | vorhanden, `GTS_PDFX`, Bedingung „FOGRA39“ (mit echtem Profil) | 2–5 |
| 4 | Farbräume | nur DeviceCMYK (X-1a), CMYK/ICC-basiert (X-3/X-4), **kein** DeviceRGB | 2–5 |
| 5 | Transparenz | X-1a/X-3: keine; X-4: erlaubt | 2–5 |
| 6 | Schriften | alle eingebettet (Playfair Display, Lato, Montserrat) als TrueType (Type0/CIDFontType2), **keine** Type3-Schriften | alle |
| 7 | TrimBox | Endformat 210 × 210 mm, Innenteil; Umschlag 2 × 210 mm + Rücken | 1–5 |
| 8 | BleedBox | TrimBox + 3 mm je Seite; Umschlag Hardcover: + 15 mm Einschlag | 1–5 |
| 9 | Schnittmarken | außerhalb der BleedBox, kein Element ragt in die Marken | 1–5 |
| 10 | Bilder im Beschnitt | randabfallende Fotos reichen bis zur BleedBox | 1–5 |
| 11 | Bildauflösung | ≥ 300 ppi effektiv (Testbilder sind groß genug), keine Hochrechnung | 1–5 |
| 12 | Schwarzer Text | nur Schwarz (K = 100 %, C = M = Y = 0) | 2–5 |
| 13 | Gesamtfarbauftrag | ≤ 300–330 % (Wert der Druckerei) in Bildern und Flächen | 2–5 |
| 14 | Haarlinien | keine Linien unter 0,1 mm außer den Schnittmarken | alle |
| 15 | Doppelseiten (Layflat) | Endformat 420 × 210 mm, Beschnitt nur außen, keiner im Falz | 5 |
| 16 | Rücken | Falzmarken an den Rückenkanten; Rückentext mittig (nur Variante 5: Hardcover-Rücken ≥ 6 mm, die Softcover-Varianten haben mit 26 Seiten nur 3,4 mm) | 1–5 |
| 17 | Korrekturabzug | **kein** PDF/X, keine TrimBox/BleedBox; Vermerk nur unter den Seiten | 6 |

## 4. Bekannte Punkte

- **Schwarz:** Chromium schreibt alle Farben als RGB. Vor der CMYK-Wandlung werden neutrale Text- und Vektorfarben (R = G = B) in Graustufen umgeschrieben (`neutral-gray.ts`), Ghostscript setzt Grau dann nur auf K. Ohne diesen Schritt wurde Schwarz zu etwa 72/67/67/88 % (≈ 300 % Farbauftrag). Graue Flächen und Linien sind dadurch ebenfalls reines K. Bilder werden nicht verändert; tiefe Schatten in Fotos bleiben Vierfarbschwarz.
- **Gesamtfarbauftrag:** Die Wandlung nutzt das Ausgabeprofil (Fogra39: 330 %). Verlangt eine Druckerei weniger (z. B. 300 % für ungestrichenes Papier), braucht es deren Profil (`MEMORYINK_CMYK_ICC`).
- **Überdrucken:** MemoryInk setzt kein Überdrucken. Schwarzer Text spart den Hintergrund aus; auf dunklen Seitenfarben kann das bei Passerschwankungen Blitzer geben. Falls die Druckerei „Schwarz überdrucken“ verlangt, macht sie das meist selbst im RIP — nachfragen.
- **Schriften (behoben am 18. November 2026):** Chromium bettete die Webfonts (woff2 aus @fontsource) als Type3-Schriften ein, manche Preflights warnen dabei („Type 3 font used“). Seitdem werden die Schriften als TrueType über fontconfig geladen (README, „Pipeline“, Schritt 3) und landen als `Type0/CIDFontType2` mit `FontFile2` im PDF — auch nach der Ghostscript-Wandlung in allen PDF/X-Varianten (Integrationstest und `PRUEFPROTOKOLL.md`, Zeile „Schriften“ mit Typ). Pro Zeichensatz-Teil gibt es eine eigene Schrift (`Lato-Regular-latin`, `Lato-Regular-latin-ext` …); der Text bleibt kopierbar (ToUnicode). Erscheint im Protokoll doch `Type3`, hat Chromium die lokalen Schriften nicht gefunden (kein fontconfig, Temp-Verzeichnis nicht beschreibbar — Warnung im Log).
- **TrimBox-Lage:** Chromium rundet die Seitenhöhe auf ganze Punkt; dadurch liegt unter dem Beschnitt 0,1 mm mehr Rand (TrimBox bei y = 13,1 statt 13 mm von unten). Endformat und Beschnitt sind exakt.
- **PDF/X-1a unter Ghostscript 10.05:** wird bewusst mit dem alten Schalter `-dPDFX` erzeugt, weil `-dPDFX=1` die TrimBox/BleedBox verliert (README, „PDF/X-4“).

## 5. Ergebnisse

### Lokal, 18. November 2026 (noch keine externe Prüfung)

Testdateien mit `MEMORYINK_CMYK_ICC=ISOcoated_v2_eci.icc` und Ghostscript 10.05.1 erzeugt (`pdfx-samples.mjs`).

| Prüfung | Werkzeug | Ergebnis |
|---------|----------|----------|
| PDF-Struktur aller 11 Dateien (Varianten 1–6) | qpdf 12.4.2 `--check` | keine Syntax- oder Stream-Fehler |
| OutputIntent (2–5) | qpdf (QDF-Ausgabe) | `GTS_PDFX`, `OutputConditionIdentifier` **FOGRA39**, `RegistryName` http://www.color.org, `Trapped /False` |
| `GTS_PDFXVersion` / PDF-Version | Prüfprotokoll | X-1a:2001 und X-3:2002 mit PDF 1.3, X-4 mit PDF 1.6; Korrekturabzug ohne |
| Farbräume | Prüfprotokoll | kein DeviceRGB in 2–5 |
| Schriften | Prüfprotokoll | alle Type0/CIDFontType2 eingebettet, keine Type3 |
| TrimBox/BleedBox | Prüfprotokoll | Innenteil 210 × 210 mm, Umschlag 423,4 × 210 mm, Beschnitt 3 mm |
| Farbdeckung | Ghostscript `inkcov` | Seitenmittel höchstens 313 % (Innenteil) bzw. 254 % (Umschlag) — Spitzenwerte nur mit einem Preflight prüfbar |

Offen bleibt die formale PDF/X-Prüfung (Checkliste Abschnitt 3) mit pdfToolbox, Acrobat oder dem Datencheck einer Druckerei. Erst danach ROADMAP 1.5 und 2.3 abhaken.

## 6. Was zurückmelden

Bitte pro geprüfter Datei: Werkzeug und Version, verwendetes Profil, Ergebnis (bestanden / Fehler / Warnungen) und den Bericht als PDF. Bei Fehlern die Fehlermeldung wörtlich und die betroffene Seite. Ergebnisse im Abschnitt „Ergebnisse“ dieser Datei eintragen und den Punkt in `ROADMAP.md` (1.5 und 2.3) abhaken.
