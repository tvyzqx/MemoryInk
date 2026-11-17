# ICC-Profile für den CMYK-/PDF/X-Export

Lege hier das CMYK-Ausgabeprofil deiner Druckerei ab. Der Export sucht in dieser Reihenfolge:

1. `MEMORYINK_CMYK_ICC` (Pfad zu einer `.icc`-Datei)
2. `ISOcoated_v2_eci.icc`, `ISOcoated_v2_300_eci.icc` oder `CoatedFOGRA39.icc` in `MEMORYINK_ICC_DIR` (im Docker-Container: dieses Verzeichnis)
3. das generische Ghostscript-Profil `default_cmyk.icc`, mit einer Warnung im Prüfbericht

Das Fogra39-Profil „ISO Coated v2 (ECI)“ gibt es kostenlos bei der European Color Initiative unter https://www.eci.org/ im Download-Bereich (Paket „ECI_Offset_2009“).
Die Profile werden nicht mit eingecheckt (`*.icc` steht in `.gitignore`).
