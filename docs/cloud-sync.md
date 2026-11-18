# Konzept: Optionale Cloud-Synchronisation

Stand: 18. November 2026 · Status: **Etappen 1–6 umgesetzt**

Das Web-Frontend speichert Projekte und Originalbilder heute nur lokal in IndexedDB. Die API bietet `/projects`-Endpunkte (SQLite), aber das Frontend nutzt sie nicht. Dieses Dokument beschreibt, wie beides optional zusammenkommen kann, ohne das lokale Arbeiten aufzugeben.

---


> **Nachtrag 18. November 2026:** Die feingranulare Projekt-API (`/projects` anlegen/ändern, `/pages`, `/cover`, `/back-cover`, `/projects/:id/upload`, `/uploads/*`) ist entfernt. Projekte entstehen und ändern sich nur noch über `/sync/projects`; Entscheidung 10 (409 für synchronisierte Projekte) ist damit gegenstandslos. Abschnitte, die die alten Routen beschreiben, sind Geschichte.
## 1. Ziele und Nicht-Ziele

**Ziele**

- Ein Projekt auf mehreren Geräten bearbeiten (z. B. Bilder am Laptop importieren, am Tablet gestalten).
- Datensicherung: Projekt und Originalbilder liegen zusätzlich auf dem Server.
- Serverseitiger Export (`POST /projects/:id/export`) ohne erneuten Bild-Upload.
- **Local-first bleibt:** Ohne Konto bzw. ohne Server funktioniert alles wie heute. Offline-Bearbeitung ist auch bei synchronisierten Projekten möglich.

**Nicht-Ziele (erste Ausbaustufe)**

- Echtzeit-Kollaboration mehrerer Personen gleichzeitig (Cursor, Live-Merge per CRDT).
- Teilen per Link oder Rechteverwaltung (Lesen/Schreiben für Dritte).
- Synchronisation der Cloud-Import-Quellen (immich, Google Photos …). Synchronisiert werden nur die importierten Bilder.

---

## 2. Ist-Zustand

### Frontend (`packages/web`)

| Aspekt | Heute |
|--------|-------|
| Speicher | IndexedDB `memoryink` v1: Store `projects` (`{id, name, updatedAt, data: JSON}`) und Store `images` (`{id, projectId, blob, filename, mimeType, width, height}`, Index `projectId`) |
| Speichern | Debounced Autosave (500 ms) des ganzen Projekts als JSON |
| IDs | Clientseitig: `generateId()` = `<Zeit base36>-<7 Zufallszeichen>` |
| Undo/Redo | Nur im Speicher, pro Sitzung |
| Exporteinstellungen | Nur im Zustand der Sitzung, gehen beim Neuladen verloren und werden nicht gespeichert |

### API (`packages/api`)

| Aspekt | Heute | Problem für Sync |
|--------|-------|------------------|
| Auth | ~~`POST /session { userId }` setzt eine beliebige userId ohne Prüfung. Sessions liegen im Speicher.~~ Seit Etappe 1: `MEMORYINK_AUTH=token\|proxy`, Sessions in SQLite | erledigt (Abschnitt 13) |
| Zuordnung | ~~Tabelle `projects` ohne Owner-Spalte.~~ Seit Etappe 1: `projects.owner_id`, fremde Projekte → 404 | erledigt (Abschnitt 13) |
| IDs | Server vergibt `nanoid()` für Projekte, Seiten und Bilder. | Client-IDs würden beim ersten Upload ersetzt, alle `imageId`-Referenzen in Slots müssten umgeschrieben werden. |
| Schreib-API | Feingranular (Cover, Seite, Rückseite …), ohne Versions- oder ETag-Prüfung | Kein Konflikterkennen. Ein Sync wären viele Einzelaufrufe ohne Transaktion. |
| Seitenreihenfolge | Es gibt keinen Endpunkt zum Umsortieren. | Umsortieren im Editor wäre nicht abbildbar. |
| Bilder | `POST /projects/:id/upload`: kein Hash, `width/height = 0`, kein EXIF. Dateien liegen unter `/uploads/<nanoid>.<ext>` (seit Etappe 1 nur noch für den Besitzer abrufbar). Seit Etappe 2 zusätzlich `/sync/blobs/*`: inhaltsadressiert, mit Dedupe und Download | erledigt für den Sync (Abschnitt 14) |
| CORS | ~~`origin: true` + `credentials: true`~~ Seit Etappe 1: `CORS_ORIGINS` und CSRF-Header | erledigt (Abschnitt 13) |
| Datenmodell | Kein `pageLayout`, keine Text-Stile über `content` hinaus, keine `ProjectImage.metadata` (EXIF, Analyse) | Nicht alles aus dem Client-Projekt hat ein Gegenstück im Server-Schema. |

**Fazit:** Die bestehenden `/projects`-Endpunkte taugen als API für Skripte und Integrationen, aber nicht direkt als Sync-Protokoll. Der Vorschlag ergänzt deshalb ein schmales, dokumentbasiertes Sync-API. Die feingranularen Endpunkte bleiben und schreiben in dasselbe Modell.

---

## 3. Grundprinzip

```
┌──────────── Browser ────────────┐            ┌──────────── Server ───────────┐
│ Editor ⇄ Zustand-Store          │            │                               │
│        ⇣ Autosave (500 ms)      │            │  projects (+ owner, revision) │
│ IndexedDB: projects, images,    │  Push/Pull │  project_documents (JSON)     │
│            sync, outbox   ──────┼──────────► │  blobs (sha256, Dateisystem)  │
│ Sync-Worker (Hintergrund)  ◄────┼─────────── │  users, sessions (SQLite)     │
└─────────────────────────────────┘            └───────────────────────────────┘
```

1. **IndexedDB bleibt die Quelle für die UI.** Der Editor liest und schreibt nie direkt gegen den Server.
2. **Sync ist pro Projekt einschaltbar** („In der Cloud sichern“). Nicht synchronisierte Projekte verhalten sich exakt wie heute.
3. **Das Projekt wird als Dokument synchronisiert** (ganzes `BookProject`-JSON mit Revisionsnummer), nicht als Folge von Einzeländerungen. Das Projekt ist klein (KB bis wenige hundert KB), Bilder werden getrennt übertragen.
4. **Bilder sind inhaltsadressiert** (SHA-256 des Originals). Upload ist idempotent und wiederaufnehmbar, Dedupe gibt es gratis.
5. **Optimistische Nebenläufigkeit:** Jeder Schreibvorgang nennt die Revision, auf der er basiert. Weicht sie ab, antwortet der Server mit 409, und der Client führt zusammen (Abschnitt 6).

---

## 4. Datenmodell

### Client (IndexedDB v2, Migration in `onupgradeneeded`)

| Store | Neu/geändert | Inhalt |
|-------|--------------|--------|
| `projects` | unverändert | wie heute |
| `images` | + `sha256` | Hash des Originals, wird beim Import berechnet (`crypto.subtle.digest`). Für Bestandsbilder lazy bei der ersten Synchronisation. |
| `sync` | neu, key `projectId` | `{ enabled, remoteRevision, base: <JSON-Snapshot des zuletzt synchronisierten Stands>, lastSyncAt, status: 'idle'\|'pending'\|'conflict'\|'error', error? }` |
| `outbox` | neu | Ausstehende Bild-Uploads und Löschungen `{ projectId, kind, imageId?, sha256?, attempts, nextTryAt }` |

Der `base`-Snapshot wird für das Drei-Wege-Zusammenführen gebraucht (Abschnitt 6). Er enthält nur das Projekt-JSON, keine Bilder.

### Server (SQLite)

```sql
CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE, display_name TEXT, created_at TEXT NOT NULL);
ALTER TABLE projects ADD COLUMN owner_id TEXT REFERENCES users(id);
ALTER TABLE projects ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN deleted_at TEXT;          -- Tombstone für Löschungen
CREATE TABLE project_documents (                          -- vollständiges BookProject-JSON
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL, document TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by_device TEXT
);
CREATE TABLE blobs (sha256 TEXT PRIMARY KEY, size INTEGER, mime_type TEXT, width INTEGER, height INTEGER,
                    stored_path TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE project_images (project_id TEXT, image_id TEXT, sha256 TEXT REFERENCES blobs(sha256),
                             filename TEXT, PRIMARY KEY (project_id, image_id));
```

- **IDs vom Client übernehmen:** Der Server akzeptiert Client-IDs für Projekt, Seiten und Bilder (Muster `^[A-Za-z0-9_-]{1,64}$`, eindeutig pro Owner bzw. Projekt). Damit gibt es kein ID-Mapping. Bei einer Kollision gibt der Server 409 zurück, und der Client vergibt eine neue Projekt-ID.
- `project_documents` ist die maßgebliche Darstellung. Die bestehenden Tabellen `pages`/`images` werden daraus abgeleitet (oder später abgelöst), damit `/projects/:id/export` und die feingranularen Endpunkte weiter funktionieren. Jeder Schreibweg erhöht `revision`.
- Blobs gibt es pro Owner (Dedupe auch projektübergreifend). Gelöscht werden sie per Referenzzählung durch einen Aufräumjob.

---

## 5. Sync-API (Vorschlag)

Alle Routen verlangen eine Anmeldung und sind auf den Owner beschränkt. Fremde Projekte ergeben **404** (nicht 403), damit ihre Existenz nicht erkennbar ist.

```
GET    /sync/projects?since=<ISO>          — {id, name, revision, updatedAt, deleted}[] (eigene, inkl. Tombstones)
GET    /sync/projects/:id                  — {revision, document}   (ETag: "<revision>")
PUT    /sync/projects/:id                  — Body {document, baseRevision}; If-Match: "<baseRevision>"
                                             201 neu | 200 {revision} | 409 {revision, document} | 413 zu groß
DELETE /sync/projects/:id                  — If-Match; setzt Tombstone
POST   /sync/blobs/missing                 — Body {sha256[]} → {missing: sha256[]}
PUT    /sync/blobs/:sha256                 — Rohdaten (Content-Type = Bild-MIME); Server prüft den Hash
GET    /sync/blobs/:sha256                 — Original (nur mit Berechtigung, nicht unter /uploads/)
GET    /sync/blobs/:sha256/preview?w=1024  — verkleinerte Vorschau (sharp, gecacht)
```

- `PUT /sync/projects/:id` prüft serverseitig, dass alle im Dokument referenzierten Bilder als Blob vorhanden sind (sonst `422 {missingBlobs}`). Dadurch kommt nie ein Projekt mit fehlenden Bildern auf ein zweites Gerät.
- Das Dokument wird mit denselben Validierungen geprüft wie heute die Einzelendpunkte (Template-IDs, Slot-Inhalte), dazu kommt eine Größengrenze (z. B. 2 MB).
- Optional später: `PUT /sync/blobs/:sha256` mit `Content-Range` für wiederaufnehmbare Uploads großer Dateien (alternativ das tus-Protokoll).

---

## 6. Abläufe

### Synchronisation einschalten (Erstkopplung)

1. Anmelden (Abschnitt 8).
2. Alle Bilder des Projekts hashen und `POST /sync/blobs/missing` aufrufen. Fehlende Bilder kommen in die `outbox`.
3. Outbox abarbeiten (sequenziell oder mit 2–3 parallelen Uploads, mit Fortschrittsanzeige).
4. `PUT /sync/projects/:id` mit `baseRevision: 0` → `base` = gesendetes Dokument, `remoteRevision` = Antwort.

### Push (nach lokalem Speichern)

Nach dem Autosave startet der Sync-Worker, gebündelt mit ca. 2–5 s Verzögerung:

1. Neue Bilder → `missing`-Abfrage → Upload über die Outbox.
2. Wenn die Outbox für dieses Projekt leer ist: `PUT` mit `baseRevision = remoteRevision`.
3. Bei `200`: `base` und `remoteRevision` aktualisieren. Bei `409`: zusammenführen (s. u.) und erneut `PUT`.

### Pull

Gezogen wird beim Öffnen eines Projekts, bei `visibilitychange`/`online` und alle ~60 s, während ein synchronisiertes Projekt offen ist (später ggf. per Server-Sent Events):

1. `GET /sync/projects?since=lastSyncAt`. Neue Projekte erscheinen unter „Zuletzt bearbeitet“ mit Cloud-Symbol. Bilder werden **lazy** geladen (zuerst Vorschau, das Original erst für Zoom/Export oder auf Wunsch „Offline verfügbar machen“).
2. Höhere Revision und keine lokalen Änderungen: übernehmen (Fast-Forward).
3. Höhere Revision und lokale Änderungen: zusammenführen.

### Konflikte: Drei-Wege-Zusammenführen

Zusammengeführt wird aus `base` (letzter gemeinsamer Stand), `local` und `remote`, und zwar **nach Einheiten**, nicht über das ganze Dokument:

| Einheit | Schlüssel | Regel |
|---------|-----------|-------|
| Projekt-Metadaten (Name, Größe, Beschnitt, Fonts, Template) | Feld | Nur eine Seite geändert → übernehmen. Beide geändert → Konflikt. |
| Seiten-Reihenfolge | Liste der Seiten-IDs | Einfügungen und Löschungen beider Seiten anwenden, die Reihenfolge der zuletzt geänderten Seite gewinnt. |
| Seite (Template) | Seiten-ID | wie Feld |
| Slot-Inhalt (Bild + Zoom/Pan, Text + Stil) | Seiten-ID + Slot-ID | wie Feld |
| Bilderliste | Bild-ID | Vereinigung. Gelöscht wird nur, wenn eine Seite löscht und die andere das Bild nicht neu verwendet. |
| Löschen vs. Ändern (Seite) | Seiten-ID | Die Änderung gewinnt, die Seite bleibt erhalten (lieber ein Element zu viel als Datenverlust). |

Echte Konflikte (dieselbe Einheit auf beiden Seiten unterschiedlich geändert) sind bei einem Bearbeiter auf zwei Geräten selten. Vorschlag: **automatisch „zuletzt gespeichert gewinnt“ pro Einheit**, plus ein unaufdringlicher Hinweis „2 Änderungen von einem anderen Gerät wurden überschrieben – ansehen“. Dort lässt sich jede Einheit einzeln zurückholen. Alternative: ein modaler Dialog „Meine / Andere Version / Beide behalten (Kopie)“.

Die Zusammenführung ist eine reine Funktion `merge3(base, local, remote) → {merged, conflicts}` in `@memoryink/core` und lässt sich vollständig per Unit-Test prüfen. Umgesetzt mit Entscheidung 4 in Etappe 4 (Abschnitt 16): „Zuletzt gespeichert“ ist das Gerät, das gerade zusammenführt und schreibt.

### Löschen

- Lokal löschen bei aktivem Sync: Rückfrage „Nur auf diesem Gerät“ oder „Überall (auch Cloud)“.
- Der Server führt Tombstones 30 Tage. Ein anderes Gerät mit lokalen Änderungen am gelöschten Projekt fragt nach („Wiederherstellen?“).

---

## 7. Bilder-Upload im Detail

- **Was wird hochgeladen?** Standard ist das unveränderte Original (nötig für 300-dpi-Druck und den serverseitigen Export). Optional gibt es den Modus „Speicher sparen“, der auf die maximal nötige Druckauflösung verkleinert (längste Kante z. B. 6000 px, JPEG q 92).
- **HEIC/HEIF** (iPhone): Die Importe aus iCloud und Dropbox lassen HEIC heute zu, eine Konvertierung im Frontend gibt es nicht, und außer Safari zeigen Browser HEIC nicht an. Entschieden (Entscheidung 6, Abschnitt 17): als Original hochladen, der Server wandelt für Vorschau und Export mit einem externen Werkzeug um (`HEIC_CONVERTER`).
- **Metadaten:** Breite, Höhe, EXIF-Datum und Ausrichtung schickt der Client mit und der Server prüft sie (sharp). Gesichtserkennung und Analyse bleiben clientseitig und werden als Teil des Projekt-Dokuments synchronisiert, nicht als eigene Bilddaten.
- **Robustheit:** Die Outbox in IndexedDB überlebt Neuladen und Absturz. Bei Fehlern gibt es exponentiellen Backoff (1 s … 5 min). Bei 413/415 wird nicht wiederholt, sondern ein Fehler am Bild angezeigt. Uploads laufen nur im Vordergrund-Tab (die Background Sync API gibt es nur in Chromium, sie ist optionales Extra).
- **Limits:** Pro Datei heute 50 MB (`@fastify/multipart`), für `PUT /sync/blobs` gilt dieselbe Grenze. Dazu kommt ein Kontingent pro Konto (Abschnitt 10).
- **Sichtbarkeit:** Blobs werden **nicht** über das öffentliche `/uploads/` ausgeliefert, sondern nur über die berechtigte Route. Das heutige `/uploads/`-Static-Serving sollte unabhängig davon abgeschaltet oder geschützt werden.

---

## 8. Authentifizierung und Autorisierung

Die heutige Session-„Anmeldung“ ist keine. Für Sync braucht es eine echte Identität. Optionen:

| Option | Aufwand | Passt zu |
|--------|---------|----------|
| **A. E-Mail-Magic-Link** (Login-Link, kein Passwort) | mittel (Mailversand nötig) | gehostete Instanz für viele Nutzer |
| **B. OAuth/OIDC** (Google; generisches OIDC für Authentik, Keycloak, immich-Nutzer) | mittel. Google-OAuth ist für Google Photos schon da. | gehostet **und** selbst gehostet (OIDC) |
| **C. Passkeys (WebAuthn)** | mittel–hoch | gehostet, als Ergänzung zu A |
| **D. Einzelnutzer-Token / Reverse-Proxy-Auth** (`MEMORYINK_AUTH=token`, Header von Authelia/oauth2-proxy) | gering | Selbsthosting im Heimnetz |

Vorschlag: **D für den Start (Selbsthosting), B (OIDC) als nächster Schritt.** Die Wahl hängt aber von der Produktentscheidung ab (Abschnitt 11).

Unabhängig von der gewählten Option:

- Sessions persistent in SQLite statt im Speicher. Cookie `HttpOnly`, `Secure`, `SameSite=Lax`, Rotation beim Login.
- **CORS** nur für die konfigurierten Frontend-Origins (`CORS_ORIGINS`), nicht `origin: true`.
- **CSRF:** Schreibende Routen verlangen einen eigenen Header (`X-MemoryInk-Client: web`) bzw. ein Double-Submit-Token.
- Alle `/projects`-, `/exports`- und `/sync`-Routen werden über `owner_id` gefiltert. Bestehende Projekte ohne Owner gehören nach der Migration einem Admin-Konto oder werden beim ersten Login übernommen (Entscheidung offen).
- Rate-Limits für Login und Upload (`@fastify/rate-limit`).

---

## 9. UI

- Startseite: Cloud-Status pro Projekt (lokal / synchronisiert / ausstehend / Konflikt / Fehler) und ein Bereich „In der Cloud“ für Projekte, die noch nicht lokal liegen.
- Editor-Header: kleiner Status („Gespeichert · in der Cloud“, „3 Bilder werden hochgeladen…“), Klick zeigt Details und den Konflikt-Hinweis.
- Einstellungen: anmelden/abmelden, belegter Speicher, „Bilder offline verfügbar halten“, „Lokale Kopie entfernen“ (Speicher im Browser freigeben).
- Abmelden: Rückfrage, ob lokale Kopien synchronisierter Projekte auf diesem Gerät bleiben sollen (wichtig für geteilte Rechner).

---

## 10. Betrieb, Datenschutz, Kosten

- Fotos sind personenbezogene Daten (Gesichter, GPS in EXIF). Für eine gehostete Instanz nötig: Auftragsverarbeitung/Datenschutzerklärung, Löschung des Kontos inkl. aller Blobs, Export aller Daten (ZIP), Hinweis zum Speicherort.
- Bei „Speicher sparen“ und in Vorschauen: GPS-EXIF entfernen (optional immer).
- Speicher: Ein Fotobuch mit 200 Originalen hat schnell 1–2 GB. Kontingent pro Konto und Aufbewahrungsfrist für inaktive Konten festlegen. Backups der SQLite-DB und des Blob-Verzeichnisses (oder S3-kompatibler Speicher).
- Verschlüsselung: im Ruhezustand über das Dateisystem/Volume. Ende-zu-Ende-Verschlüsselung würde den serverseitigen Export unmöglich machen, daher nicht vorgesehen.

---

## 11. Entscheidungen

### Getroffen (18. November 2026)

| # | Thema | Entscheidung |
|---|-------|--------------|
| 1 | Zielbetrieb | **Selbsthosting** (ein Haushalt pro Server). Das Datenmodell bleibt mehrbenutzerfähig (`owner_id`). |
| 2 | Auth zuerst | **Token- und Proxy-Auth** (`MEMORYINK_AUTH=token\|proxy`). OIDC kommt später. |
| 8 | Bestandsprojekte ohne Owner | Gehen an den **ersten angelegten Nutzer** (bzw. an den impliziten Nutzer `local`, solange die Auth aus ist). |
| 11 | Exporteinstellungen | Gehören zum Projekt (`BookProject.exportSettings`) und werden mitsynchronisiert (umgesetzt in `2b08002`). |
| – | Default ohne `MEMORYINK_AUTH` | **Offen mit implizitem Nutzer `local`** (Verhalten wie heute, Warnung im Log). Schutz per `MEMORYINK_AUTH=token` oder `proxy`. |
| – | Zustandsloser Export `POST /export` | Braucht bei aktiver Auth **einen Login**. Die Web-App bekommt dafür einen Login-Dialog. |
| – | Nutzerverwaltung | **CLI** (`node packages/api/dist/cli.js user add|list|revoke`). Das Token wird einmal ausgegeben, gespeichert wird nur der SHA-256-Hash in SQLite. |
| – | Nutzer bei Proxy-Auth | Werden beim ersten Aufruf mit dem Header **automatisch angelegt**, sperren per `user revoke`. |
| – | `Secure`-Cookie | `COOKIE_SECURE=auto` (Default): Secure nur bei HTTPS (auch hinter einem vertrauenswürdigen Proxy per `X-Forwarded-Proto`), damit HTTP im Heimnetz funktioniert. `true`/`false` erzwingt es. |

### Getroffen (18. November 2026, vor Etappe 2)

| # | Thema | Entscheidung |
|---|-------|--------------|
| 5 | Originale oder verkleinert, GPS | **Unverändertes Original** hochladen (der Hash gilt für das Original, volle Druckqualität, serverseitiger Export). GPS-EXIF bleibt im Original und wird nur in Vorschauen entfernt (Selbsthosting: die Daten bleiben im Haushalt). |
| 6 | HEIC/HEIF | **Original hochladen, der Server konvertiert** (sharp/libheif) für Vorschau und Export. Etappe 2 speichert HEIC nur als Blob, die Konvertierung kommt mit der Vorschau-Route (Etappe 5). |
| 9 | Server-Modell | **`project_documents` (JSON) ist maßgeblich.** `pages`/`images` werden daraus abgeleitet bzw. später abgelöst. |
| 12 | Speicher-Backend | **Lokales Dateisystem** (`BLOB_DIR`) hinter einem kleinen `BlobStore`-Interface, damit S3-kompatibler Speicher später ohne Umbau dazukommen kann. |

### Getroffen (18. November 2026, vor Etappe 3)

| # | Thema | Entscheidung |
|---|-------|--------------|
| 3 | Opt-in-Ebene | **Pro Projekt** („In der Cloud sichern“). Nicht synchronisierte Projekte verhalten sich exakt wie bisher, Bestandsprojekte werden nicht ungefragt hochgeladen. |
| 7 | Lokale Kopien auf Zweitgeräten | **Originale bei Bedarf laden:** Das Dokument kommt sofort, die Originale werden geladen, wenn das Projekt geöffnet wird (im Hintergrund). Vorschau-Route und „Offline verfügbar halten“ folgen in Etappe 5. |
| 10 | Feingranulare `/projects`-Endpunkte | **Lesend und Export bleiben**, schreibende Einzelendpunkte sind *deprecated* (Header `Deprecation: true`). Für synchronisierte Projekte lehnen sie Schreibzugriffe mit `409` ab, damit es nur einen Schreibweg mit Revisionslogik gibt. Entfernt werden sie in einer späteren Version. |

### Getroffen (18. November 2026, nach Etappe 3)

| # | Thema | Entscheidung |
|---|-------|--------------|
| 4 | Konfliktverhalten | **Automatisch „zuletzt gespeichert gewinnt“ pro Einheit** (Abschnitt 6) plus unaufdringlicher Hinweis „N Änderungen von einem anderen Gerät wurden überschrieben – ansehen“, dort einzeln zurückholbar. Die Konfliktkopie aus Etappe 3 entfällt damit. |

### Getroffen (18. November 2026, vor Etappe 5)

| # | Thema | Entscheidung |
|---|-------|--------------|
| 6 (präzisiert) | HEIC-Umwandlung | Externes Werkzeug, einstellbar per `HEIC_CONVERTER` (`heif-dec` im Docker-Image), weil sharp kein HEVC dekodiert. |
| 7 (präzisiert) | Bilder auf Zweitgeräten | **Vorschau, Original bei Bedarf**; „Offline verfügbar halten“ pro Projekt. |
| – | Tombstone auf anderen Geräten | Ohne lokale Änderungen wird die Kopie entfernt, sonst „Wiederherstellen“ / „Auch hier löschen“. |
| – | Export synchronisierter Projekte | Auf dem Server aus den Blobs, Fallback über `POST /export`. |

### Getroffen (18. November 2026, vor Etappe 6)

| # | Thema | Entscheidung |
|---|-------|--------------|
| 13 | Kontingent | **`QUOTA_BYTES` als Default** (ohne Angabe unbegrenzt), pro Nutzer per `memoryink user quota <name> 20G\|default\|unlimited` überschreibbar. Gezählt werden die Originale (Blobs) des Kontos. |
| 13 | Aufbewahrung | **Tombstones 90 Tage** (`TOMBSTONE_TTL_DAYS`), danach endgültig entfernt. Bilder, die nur noch in gelöschten Projekten vorkommen, werden nach der Schonfrist sofort freigegeben. **Inaktive oder widerrufene Konten werden nie automatisch gelöscht** (`memoryink user delete`). |
| 14 | Teilen/Kollaboration | **Später, kein Umbau jetzt.** `owner_id` bleibt; eine Tabelle `project_members` käme bei Bedarf mit einer Migration. |
| – | Aufräumjob | Im API-Prozess (`GC_INTERVAL_HOURS`, Default 24) und per CLI `memoryink gc [--dry-run]`. |
| – | Konto | Export (ZIP mit Dokumenten und Originalen) und „Cloud-Daten löschen“ in der Web-App und per CLI; das Konto selbst entfernt nur der Admin. |
| – | Monitoring | `GET /metrics` (Prometheus) und `GET /health` mit Prüfung von Datenbank und Speicher. |

Details in Abschnitt 18.

### Getroffen (18. November 2026, Konto-Import)

| Thema | Entscheidung |
|-------|--------------|
| Wege | **CLI und Web-App:** `memoryink user import <name> <datei.zip>` (Umzug, Modus `none`) und „Aus ZIP wiederherstellen“ im Konto-Bereich (`POST /account/import`). |
| Vorhandene Projekte | **Überspringen.** Ein zweiter Import ist harmlos; Tombstones des Kontos werden wiederbelebt, eine ID eines anderen Kontos bekommt eine neue ID. |
| Kontingent | **Web ja (`507`), CLI nein** (mit Hinweis im Bericht). |

Details in Abschnitt 19.

### Getroffen (18. November 2026, Hinweis „überschrieben“ auf allen Geräten)

| Thema | Entscheidung |
|-------|--------------|
| Empfänger | **Alle anderen Geräte**, die das Projekt synchronisieren (auch ein drittes). |
| Aufbewahrung auf dem Server | **30 Tage, höchstens 50 pro Projekt.** |

Details in Abschnitt 20.

### Noch offen

Keine. (Die Vorschläge der ursprünglichen Liste stehen in den Abschnitten oben.)

<details><summary>Ursprüngliche Liste</summary>


1. **Zielbetrieb:** Nur Selbsthosting (eine Familie, ein Server) oder gehosteter Dienst mit vielen Konten? Davon hängen Auth, Kontingente und Rechtliches ab.
2. **Auth-Verfahren:** Einzelnutzer-Token/Proxy-Auth, OIDC, Magic Link, Passkeys oder eine Kombination (Abschnitt 8)?
3. **Opt-in-Ebene:** Sync pro Projekt einschaltbar (Vorschlag) oder für alle Projekte, sobald man angemeldet ist?
4. **Konfliktverhalten:** Automatisch „zuletzt gespeichert gewinnt“ pro Einheit plus Hinweis (Vorschlag) oder immer ein Dialog?
5. **Originale vs. verkleinerte Bilder:** Standardmäßig Originale hochladen (Vorschlag) oder auf Druckauflösung verkleinern? Sollen GPS-Daten entfernt werden?
6. **HEIC:** Konvertierung im Browser oder auf dem Server?
7. **Lokale Kopien:** Sollen auf einem zweiten Gerät die Originale automatisch heruntergeladen werden (offline-fähig, viel Speicher) oder nur Vorschauen und Originale bei Bedarf (Vorschlag)?
8. **Bestandsdaten auf dem Server:** Wem gehören Projekte, die heute ohne Owner in SQLite liegen (Admin-Konto, erster Login, löschen)?
9. **Server-Modell:** Wird `project_documents` (JSON) maßgeblich und lösen sich `pages`/`images` darin auf (einfacher, Vorschlag)? Oder bleiben die relationalen Tabellen führend und das Dokument wird daraus erzeugt?
10. **Feingranulare `/projects`-Endpunkte:** beibehalten (für Skripte/Integrationen), nur lesend machen oder entfernen?
11. **Exporteinstellungen** (Druckerei-Preset usw.): Sollen sie zum Projekt gehören und mitsynchronisiert werden? Heute gehen sie beim Neuladen verloren.
12. **Speicher-Backend:** lokales Dateisystem (Vorschlag für den Start) oder S3-kompatibel (MinIO, Hetzner, …)?
13. **Kontingent und Aufbewahrung:** Wie viel Speicher pro Konto, wie lange werden Tombstones und inaktive Konten aufbewahrt?
14. **Teilen/Kollaboration:** Ist das ein späteres Ziel? Dann sollte das Datenmodell schon jetzt Rollen zulassen (`project_members` statt nur `owner_id`).

---

</details>

## 12. Umsetzung in Etappen (Vorschlag)

1. **Absichern ohne Sync** (Detailplan in Abschnitt 13).
2. **Bilder:** Hash beim Import, IndexedDB v2, `/sync/blobs/*` mit Tests (Hash-Prüfung, Berechtigung, Dedupe).
3. **Dokument-Sync ohne Konflikte:** `GET/PUT /sync/projects/:id` mit Revision. Push/Pull nur als Fast-Forward, bei 409 vorerst „Kopie anlegen“ (Detailplan in Abschnitt 15, mit Etappe 4 abgelöst).
4. **`merge3` in core** mit umfangreichen Unit-Tests, dann im Sync-Worker verwenden. Dazu Konflikt-Hinweis in der UI (Detailplan in Abschnitt 16).
5. **Zweites Gerät:** Liste „In der Cloud“, Lazy-Load der Bilder, Vorschau-Route (Detailplan in Abschnitt 17).
6. **Betrieb:** Kontingente, Konto löschen/exportieren, Aufräumjob für Blobs, Monitoring (Detailplan in Abschnitt 18).

**Tests:** Unit-Tests für `merge3`, Outbox-Retry und IndexedDB-Migration (fake-indexeddb). API-Tests für Owner-Isolation (Projekt eines anderen Kontos → 404), ETag/409 und Blob-Hash-Prüfung. E2E mit zwei Browser-Kontexten als „zwei Geräte“: A ändert, B sieht die Änderung. Beide ändern offline verschiedene Seiten → nach dem Sync sind beide Änderungen da.

---

## 13. Etappe 1 im Detail: API absichern

**Konfiguration**

| Variable | Werte | Bedeutung |
|----------|-------|-----------|
| `MEMORYINK_AUTH` | `none` (Default), `token`, `proxy` | `none`: alle Anfragen laufen als Nutzer `local` |
| `MEMORYINK_AUTH_HEADER` | Default `Remote-User` | Header mit dem Nutzernamen bei `proxy` (Authelia, Authentik, oauth2-proxy) |
| `MEMORYINK_TRUSTED_PROXIES` | IPs/CIDRs, Pflicht bei `proxy` | Nur von diesen Adressen wird der Header akzeptiert |
| `CORS_ORIGINS` | kommagetrennte Origins | Ersetzt `origin: true`. Ohne Angabe: nur dieselbe Origin bzw. `http://localhost:*` im Dev-Betrieb |

**Server**

- Tabelle `users (id, name UNIQUE, token_hash, created_at, revoked_at)`. `projects.owner_id`, Migration idempotent per `PRAGMA table_info`. Bestandsprojekte ohne Owner gehen an den ersten Nutzer (bzw. `local`).
- Login bei `token`: `POST /session { token }` prüft den Hash zeitkonstant und setzt die Session. Das alte `{ userId }` ist nur bei `none` erlaubt. Alternativ `Authorization: Bearer <token>` für Skripte.
- Fastify-Hook `requireUser` für alle Routen außer `/health`, `GET /`, `GET /export/presets` und `POST/GET/DELETE /session`. Fremde Projekte ergeben 404.
- Betroffene Routen: `/projects*`, `/projects/:id/upload`, `/projects/:id/export`, `/exports/:id/*` (über das Projekt), `POST /export`, `/tmp-exports/*` (Session-Bindung des Exports), `/uploads/*`. Statisches `/uploads/` entfällt bzw. läuft über eine geprüfte Route.
- Sessions persistent in SQLite (eigener Store für `@fastify/session`). Cookie `Secure` in Produktion, `SameSite=Lax`.
- CSRF: Schreibende Anfragen mit Session-Cookie verlangen den Header `X-MemoryInk-Client: web`. Bei Bearer-Token entfällt das.
- Rate-Limit für `POST /session` (Brute Force).
- CLI `packages/api/src/cli.ts`: `user add <name>` (gibt das Token einmal aus), `user list`, `user revoke <name>`.

**Web**

- `GET /session` liefert zusätzlich `authMode`. Bei `token` zeigt die App vor dem Export (und später für den Sync) einen Login-Dialog mit Token-Eingabe. Bei `proxy` gibt es einen Hinweis bzw. eine Weiterleitung zum Proxy-Login.
- Alle `fetch`-Aufrufe zur API mit `credentials: 'include'` und Header `X-MemoryInk-Client: web`.

**Tests:** Owner-Isolation (Nutzer B sieht A's Projekt nicht → 404), Token-Login richtig/falsch/widerrufen, Proxy-Header nur von vertrauenswürdiger IP, CSRF-Header-Pflicht, Migration der Bestandsprojekte, `none`-Modus unverändert. E2E läuft weiter im `none`-Modus, dazu ein E2E-Test im `token`-Modus für Login und Export.

**Umgesetzt (18. November 2026)**, mit diesen Präzisierungen:

- Der Auth-Hook (`packages/api/src/plugins/auth.ts`) prüft auch den Besitz: Jede Route unter `/projects/:id…` und `/exports/:id/…` ergibt für fremde Projekte 404, ohne dass die einzelnen Routen daran denken müssen.
- Temporäre Exporte (`/tmp-exports`) sind an den **Nutzer** gebunden (Datei `owner` im Exportverzeichnis), nicht an die Session. So funktionieren sie auch mit Bearer-Token und nach einem erneuten Login.
- Der CSRF-Header gilt im `token`- **und** im `proxy`-Modus (der Proxy authentifiziert ebenfalls per Cookie) für alle schreibenden Anfragen ohne Bearer-Token, auch für den Login selbst. Im `none`-Modus entfällt er.
- Ein ungültiges Bearer-Token fällt nie auf das Session-Cookie zurück. Widerrufene Nutzer verlieren Token und Sitzungen sofort (Prüfung pro Anfrage, `user revoke` löscht zusätzlich die Sitzungen).
- Projekte ohne Besitzer bzw. von `local` werden beim Start und bei jedem Login im `token`/`proxy`-Modus dem ersten aktiven Nutzer zugeordnet. Zurück im `none`-Modus sieht `local` nur die eigenen Projekte.
- ~~Noch offen für spätere Etappen: Google-Photos-Tokens liegen weiterhin global auf dem Server (nicht pro Nutzer). Upload-Rate-Limits fehlen noch.~~ Beides in Etappe 2 erledigt (Abschnitt 14).

---

## 14. Etappe 2 im Detail: Bilder

**Ziel:** Jedes lokal importierte Bild hat einen SHA-256-Hash, die IndexedDB kennt Sync-Zustand und Outbox, und der Server nimmt Bilder inhaltsadressiert und pro Nutzer entgegen. Noch kein Dokument-Sync und keine UI dafür (Etappe 3).

**Konfiguration**

| Variable | Default | Bedeutung |
|----------|---------|-----------|
| `BLOB_DIR` | `$DATA_DIR/blobs` | Ablage der Bilder (`<ab>/<cd>/<sha256>`) |
| `BLOB_MAX_BYTES` | 50 MB | Größte Bilddatei (wie beim Multipart-Upload) |
| `UPLOAD_RATE_LIMIT` | 600 pro Minute | Uploads pro Nutzer (bzw. IP) und Minute für `PUT /sync/blobs/:sha256`, `POST /projects/:id/upload` und `POST /export` |

**Server**

- Tabelle `blobs (owner_id, sha256, size, mime_type, width, height, created_at, PRIMARY KEY (owner_id, sha256))`. Ein Blob gehört einem Nutzer. Auf der Platte liegt jeder Inhalt nur einmal (`BlobStore`, Dedupe über alle Nutzer). Wer einen Blob nutzen will, muss ihn trotzdem einmal vollständig hochladen: Den Hash zu kennen reicht nicht.
- `BlobStore`-Interface (`has`, `put(sha256, tempFile)`, `open`, `remove`) mit `FsBlobStore`. Geschrieben wird über eine Temp-Datei im selben Verzeichnisbaum und `rename` (atomar).
- `POST /sync/blobs/missing { sha256: string[] }` (höchstens 1000, nur `^[0-9a-f]{64}$`) → `{ missing }`: die Hashes, die **dieser Nutzer** noch nicht hat.
- `PUT /sync/blobs/:sha256`, Body = Rohdaten, `Content-Type` = Bild-MIME (`image/jpeg|png|webp|gif|avif|tiff|heic|heif`). Der Server streamt in eine Temp-Datei und hasht dabei. Antworten: `201` neu, `200` hatte der Nutzer schon, `400` ungültiger Hash, `413` zu groß, `415` falscher Typ oder kein lesbares Bild, `422` Hash stimmt nicht. Breite und Höhe ermittelt der Server selbst (sharp). Kann sharp HEIC/HEIF nicht lesen (die vorgebauten sharp-Binaries bringen keinen HEVC-Decoder mit), wird der Blob ohne Abmessungen gespeichert.
- `GET /sync/blobs/:sha256` (auch `HEAD`) liefert das Original nur dem Besitzer, sonst 404. `ETag: "<sha256>"`, `Cache-Control: private, max-age=31536000, immutable`, `If-None-Match` → 304.
- Alle `/sync/*`-Routen laufen durch den Auth-Hook aus Etappe 1 (Anmeldung, CSRF-Header bei Cookie-Auth).

**Restpunkte aus Etappe 1**

- Google-Photos-Tokens **pro Nutzer** (im Speicher, nach Nutzer-ID). Der OAuth-Callback ist öffentlich und ordnet die Tokens über einen zufälligen `state` zu, der beim Abruf der Auth-URL an den Nutzer gebunden wird (10 Minuten gültig, einmal verwendbar). Das schützt zugleich gegen OAuth-CSRF.
- Upload-Rate-Limit (`UPLOAD_RATE_LIMIT`), Schlüssel ist die Nutzer-ID.

**Web**

- `ImageMetadata.sha256` (core) und `StoredImage.sha256`: Beim Datei-Import wird der Hash per `crypto.subtle.digest('SHA-256')` parallel zu Abmessungen und EXIF berechnet. Bilder aus Cloud-Importen (immich, Google Photos, iCloud, Dropbox) liegen nicht lokal vor und bekommen ihren Hash erst, wenn sie für den Sync geladen werden (Etappe 3).
- IndexedDB v2 (`onupgradeneeded` ab `oldVersion < 2`): Index `sha256` auf `images`, neue Stores `sync` (key `projectId`) und `outbox` (autoIncrement, Index `projectId`). Bestehende Daten bleiben unverändert, fehlende Hashes rechnet `ensureImageHashes(projectId)` nach.
- `api/sync.ts`: `findMissingBlobs(hashes)` und `uploadBlob(sha256, blob)` (über `apiFetch`, mit CSRF-Header). Genutzt werden sie ab Etappe 3 vom Sync-Worker.

**Tests:** API: Upload richtig/falscher Hash/zu groß/falscher Typ, `missing` pro Nutzer, Dedupe (zweiter Upload → 200, eine Datei auf der Platte), Nutzer B sieht A's Blob nicht (404) und muss ihn selbst hochladen, `If-None-Match`, Rate-Limit, Google-`state`. Web (neu: vitest + fake-indexeddb): Migration v1 → v2 mit Bestandsdaten, Hash-Nachberechnung, Outbox-CRUD, `sha256Hex`.

**Umgesetzt (18. November 2026)**, mit diesen Präzisierungen:

- Commits: `a9215d1` (API `/sync/blobs`, Upload-Rate-Limit), `3ab67c8` (Google Photos pro Nutzer), `7a8e9ab` (Web: Hash, IndexedDB v2, `api/sync.ts`).
- `400` gilt auch für einen leeren Upload. `413` kommt sofort bei zu großem `Content-Length`, sonst beim Überschreiten während des Streamens. Temp-Dateien werden in jedem Fehlerfall gelöscht.
- Die Abmessungen berücksichtigen die EXIF-Ausrichtung (5–8 → Breite und Höhe getauscht), wie der Browser das Bild anzeigt.
- Erkennt sharp ein anderes Format als den `Content-Type` (z. B. PNG als `image/jpeg`), antwortet der Server mit `415`. HEIC/HEIF, das sharp nicht lesen kann, wird nur als ISO-BMFF-Container (`ftyp`) akzeptiert.
- `missing` dedupliziert die Liste. Ein abgelehnter Upload (falscher Hash) gibt keinen Zugriff auf einen fremden Blob mit diesem Hash.
- Google Photos: Beim Abruf der Auth-URL wird ein `state` an den Nutzer gebunden, der öffentliche Callback ordnet die Tokens darüber zu (einmal verwendbar, 10 Minuten). Zusätzlich behoben: `proxy-image` holte beliebige URLs mit dem Google-Token des Nutzers (jetzt nur noch `*.googleusercontent.com` über HTTPS), und der Callback setzte den `error`-Parameter ungeescaped ins HTML.
- Outbox: Pro Projekt wird derselbe Blob nur einmal eingereiht. `markOutboxFailed` setzt den Backoff (1 s, 2 s, 4 s … höchstens 5 min). Beim Löschen eines Projekts verschwinden auch Sync-Zustand und Outbox-Einträge.
- Web-Unit-Tests laufen mit `pnpm --filter @memoryink/web test` (vitest, `src/**/*.test.ts`) und sind Teil von `pnpm test`. Ein E2E-Test prüft nach dem Import Schema v2 und den Hash in IndexedDB.
- Noch offen für Etappe 3: Bilder aus Cloud-Importen (immich, Google Photos, iCloud, Dropbox) liegen nicht lokal vor und haben noch keinen Hash. Der Sync-Worker muss sie zuerst laden. Google-Photos-Tokens liegen weiterhin nur im Speicher (nach einem Neustart neu verbinden).

---

## 15. Etappe 3 im Detail: Dokument-Sync ohne Konflikte

> Die Konfliktkopie dieser Etappe ist seit Etappe 4 (Abschnitt 16) durch das Zusammenführen ersetzt.

**Ziel:** Ein Projekt lässt sich pro Projekt „In der Cloud sichern“. Änderungen gehen nach dem Autosave als Fast-Forward an den Server, beim Öffnen wird gezogen. Ein zweites Gerät sieht das Projekt in einer Liste „In der Cloud“ und kann es laden. Echte Zusammenführung (`merge3`) kommt erst in Etappe 4: Bei `409` legt der Client vorerst eine **Kopie** seiner Version an und übernimmt den Serverstand.

**Konfiguration**

| Variable | Default | Bedeutung |
|----------|---------|-----------|
| `SYNC_DOC_MAX_BYTES` | 2 MB | Größtes Projekt-Dokument für `PUT /sync/projects/:id` (sonst `413`) |

**Server**

- Migration (idempotent): `projects.revision INTEGER NOT NULL DEFAULT 0`, `projects.deleted_at TEXT`, Tabelle `project_documents (project_id PK → projects ON DELETE CASCADE, revision, document, updated_at, updated_by_device)`. Revision 0 heißt: nie per Sync geschrieben (Bestandsprojekt der feingranularen API).
- `project_documents` ist maßgeblich (Entscheidung 9). `GET /projects/:id` liefert für synchronisierte Projekte das Dokument, `GET /projects` zählt Seiten und Bilder daraus. Die Spalten `name`, `book_template_id`, `size_*`, `bleed`, `fonts`, `updated_at` von `projects` werden beim Schreiben nachgeführt (für Listen). `pages`/`images` werden nicht abgeleitet: Ihre `id` ist global eindeutig, Client-IDs sind es nur pro Projekt (eine „Kopie“ behält z. B. ihre Seiten-IDs).
- `GET /sync/projects?since=<ISO>` → `{ projects: [{id, name, revision, updatedAt, deleted}], serverTime }`: eigene Projekte mit `revision > 0`, die seit `since` geändert wurden, inkl. Tombstones. Der Client merkt sich `serverTime` (nicht die eigene Uhr) für den nächsten Abruf.
- `GET /sync/projects/:id` → `{ id, revision, document, updatedAt }`, `ETag: "<revision>"`, `If-None-Match` → `304`. Fremde, unbekannte und nie synchronisierte Projekte → `404`. Gelöschte → `410 {revision, deleted: true}`.
- `PUT /sync/projects/:id`, Body `{ document, baseRevision, deviceId? }`, alternativ `If-Match: "<rev>"` (muss zu `baseRevision` passen):
  - Validierung wie bei den Einzelendpunkten plus Struktur: `document.id` = `:id`, IDs von Projekt, Seiten und Bildern nach `^[A-Za-z0-9_-]{1,64}$` und eindeutig, Template-IDs, Slot-Inhalte (`parsePageContent`), höchstens 2000 Seiten und 10 000 Bilder → sonst `400 {errors}`.
  - Neues Projekt (ID unbekannt, `baseRevision` 0) → `201 {revision: 1}`. Die Client-ID wird übernommen. Gehört die ID einem anderen Nutzer → `409 {error: 'id_taken'}` (ohne Dokument), der Client vergibt eine neue ID.
  - Revision passt → `200 {revision: n+1}`. Passt sie nicht → `409 {error: 'conflict', revision, document}`.
  - Jedes Bild mit `metadata.sha256` muss als Blob des Nutzers vorliegen → sonst `422 {missingBlobs}`. Bilder ohne Hash (Cloud-Import, der nicht geladen werden konnte) sind erlaubt, auf anderen Geräten fehlen sie dann.
  - Zu groß → `413`. Tombstone: Ein `PUT` mit der Revision des Tombstones stellt das Projekt wieder her, sonst `410`.
- `DELETE /sync/projects/:id` mit `If-Match` → Tombstone (`deleted_at`, `revision + 1`, Dokument wird entfernt), `409` bei falscher Revision, `428` ohne `If-Match`.
- Feingranulare Schreibrouten (`POST/PATCH/PUT/DELETE /projects/:id…`, Upload) antworten für synchronisierte Projekte mit `409` und tragen generell `Deprecation: true`. Gelöschte Projekte sind dort `404`.

**Web**

- `api/sync.ts`: `listRemoteProjects(since)`, `getRemoteProject(id, knownRevision?)`, `putRemoteProject(id, document, baseRevision)` (liefert ein Ergebnisobjekt `ok | conflict | missingBlobs | idTaken | deleted`), `deleteRemoteProject`.
- `sync/document.ts`: `toSyncDocument(project, hashes)` macht aus dem lokalen Projekt das Server-Dokument: `sha256` aus dem Bild-Store, `metadata.path` leer bei Bildern mit Hash (Objekt-URLs gelten nur in dieser Sitzung). Verglichen wird per JSON-Text mit `base`.
- `sync/engine.ts` (`SyncEngine`, Abhängigkeiten injiziert, damit per vitest testbar), ein Durchlauf pro Projekt, nie zwei gleichzeitig:
  1. Bilder vorbereiten: fehlende Hashes nachrechnen (`ensureImageHashes`). **Cloud-Import-Bilder** ohne lokalen Blob werden über ihre URL geladen (wie beim Export), gehasht und im Bild-Store abgelegt. Schlägt das fehl, bleibt das Bild ohne Hash und wird als „nicht übertragbar“ gezählt.
  2. `missing` abfragen, fehlende Blobs in die Outbox, Outbox des Projekts abarbeiten (Backoff aus Etappe 2). Stehen noch Uploads aus, endet der Durchlauf mit `pending` und plant den nächsten.
  3. Lokal geändert (Dokument ≠ `base`) → `PUT` mit `remoteRevision`. `200/201`: `base`/`remoteRevision` setzen. `422`: Blobs nachreichen, einmal erneut. `409 conflict`: **Kopie anlegen** (neue Projekt-, Seiten- und Bild-IDs, Name „… (Konflikt <Datum>)“, Bilder im Store dupliziert, ohne Sync) und den Serverstand übernehmen. `idTaken`: Fehlerstatus.
  4. Nicht geändert → `GET` mit `If-None-Match`. Neuere Revision → übernehmen (Fast-Forward): IndexedDB schreiben und, falls das Projekt offen ist, den Editor-Zustand ersetzen (Undo-Verlauf wird geleert). Fehlende Originale werden im Hintergrund geladen (Entscheidung 7).
- Auslöser: nach jedem Autosave eines synchronisierten Projekts (gebündelt, 2 s), beim Öffnen, bei `online`/`visibilitychange` und alle 60 s, solange ein synchronisiertes Projekt offen ist.
- UI (minimal): Im Editor-Header ein Status („Nur lokal“ mit Knopf „In der Cloud sichern“, „Synchronisiert“, „Wird synchronisiert …“, „2 Bilder werden hochgeladen“, Fehler mit Knopf „Anmelden“ bzw. „Erneut versuchen“, Hinweis auf eine angelegte Konfliktkopie). Auf der Startseite ein Wolken-Symbol an synchronisierten Projekten und ein Bereich „In der Cloud“ mit Projekten, die auf diesem Gerät fehlen („Laden“).
- Löschen bleibt in Etappe 3 lokal („nur auf diesem Gerät“); das Projekt erscheint danach wieder unter „In der Cloud“. Die Rückfrage „Überall löschen“ kommt mit Etappe 5.

**Tests:** API: Owner-Isolation (GET/PUT/DELETE fremder Projekte), ETag/`If-None-Match`, `409` mit Serverdokument, `422 missingBlobs`, `413`, `400` bei ungültigen IDs, Client-ID übernommen, `id_taken`, `since`-Liste mit Tombstones, gesperrte Einzelendpunkte. Web (vitest + fake-indexeddb): `toSyncDocument`, Engine mit gefälschter API (Erstkopplung mit Upload, Fast-Forward-Push, Pull, 409 → Kopie, 422 → Nachreichen, Cloud-Import-Hash). E2E mit zwei Browser-Kontexten im Token-Modus: Gerät A sichert ein Projekt in der Cloud, Gerät B lädt es aus „In der Cloud“ und sieht Bild und Seite. A ändert, B sieht die Änderung nach dem Öffnen.

**Umgesetzt (18. November 2026)**, mit diesen Präzisierungen:

- Commits: `0ae51d0` (API `/sync/projects`, gesperrte Einzelendpunkte), `cc609c4` (Web: Sync-Worker, Status, Liste „In der Cloud“), `16df34b` (abgelehnte Originale, E2E mit zwei Geräten).
- Server: `services/document-service.ts` (Validierung, Revisionen in einer Transaktion), Routen in `routes/sync.ts`. `parsePageContent` liegt jetzt in `services/page-content.ts`. Die Sperre der Einzelendpunkte sitzt im Auth-Hook (`plugins/auth.ts`), wie die Besitzprüfung. `PUT` ohne `baseRevision` und ohne `If-Match` ergibt `428`, widersprüchliche Angaben `400`. Ein `409` wegen veralteter Revision enthält `deleted: true`, wenn das Projekt inzwischen gelöscht wurde.
- `GET /projects/:id` liefert für synchronisierte Projekte das Dokument. ~~Der serverseitige Export `POST /projects/:id/export` findet für solche Projekte die Bilder noch nicht~~ — seit Etappe 5 exportiert er aus den Blobs (Abschnitt 17).
- Web: `sync/document.ts` (Dokument, kanonisches JSON zum Vergleich, Kopie mit neuen IDs), `sync/engine.ts` (`SyncEngine`), `sync/runtime.ts` (Auslöser, Zustand für die UI), `components/SyncStatus.tsx`, Liste „In der Cloud“ in `SavedProjects.tsx`. Die Geräte-ID (`memoryink:device` in `localStorage`) geht als `deviceId` mit und landet in `updated_by_device`.
- Push fragt `missing` nur für Bilder ab, die seit dem letzten synchronisierten Stand neu sind; was trotzdem fehlt, meldet der `422`.
- Lehnt der Server ein Original ab (`413/415/422`, z. B. eine beschädigte Datei), wird das Projekt **ohne dieses Original** synchronisiert (das Bild fehlt dann auf anderen Geräten und zählt als „ohne Original“), statt den ganzen Abgleich zu blockieren. Die Ablehnung gilt für die laufende Sitzung.
- Cloud-Import-Bilder: Der Worker lädt sie über ihre URL wie der Export. Google Photos liefert dabei die 800-px-Vorschau des Proxys, nicht das Original; immich-Bilder liegen als Objekt-URL der Vorschau vor und sind nur in der Sitzung des Imports ladbar. Die Originale dieser Quellen über die API zu holen, ist ein Restpunkt.
- Ein vom Server übernommener Stand ersetzt den Editor-Zustand und leert den Undo-Verlauf. Hat der Editor ungespeicherte Änderungen, wird nicht übernommen; der nächste Push bekommt dann den `409` und legt die Kopie an. Die Kopie enthält den Editor-Stand.
- Die Liste „In der Cloud“ fragt ohne `since` ab (vollständige Liste). `since` nutzt der Client erst mit dem periodischen Abgleich der Projektliste in Etappe 5.
- Tests: API 19 neue Tests (`sync-projects.test.ts`) plus Migration, Web 13 Tests (`sync/engine.test.ts`) mit einem simulierten Server, E2E `11-cloud-sync.spec.ts` mit zwei Browser-Kontexten im Token-Modus (A sichert, B lädt mit Originalen, A fügt eine Seite hinzu, B sieht sie beim Öffnen, gleichzeitige Änderung → genau eine Konfliktkopie). Das Test-JPEG der E2E-Fixtures ist für sharp nicht lesbar; der Sync-Test verwendet deshalb PNGs.

---

## 16. Etappe 4 im Detail: Zusammenführen statt Konfliktkopie

**Ziel:** Ändern zwei Geräte dasselbe Projekt gleichzeitig, führt der Sync-Worker die Stände nach Einheiten zusammen (Abschnitt 6, Entscheidung 4). Verschiedene Einheiten (z. B. verschiedene Seiten) kommen ohne Rückfrage zusammen. Hat nur dieselbe Einheit auf beiden Seiten verschiedene Werte, gewinnt „zuletzt gespeichert“, und das Gerät zeigt im Editor-Kopf „N Änderungen von einem anderen Gerät überschrieben – ansehen“. Dort lässt sich jede Einheit einzeln zurückholen. Es wird keine Kopie mehr angelegt.

### Entscheidungen (18. November 2026, vor Etappe 4)

| Thema | Entscheidung |
|-------|--------------|
| Was heißt „zuletzt gespeichert“? | **Das Gerät, das gerade zusammenführt und schreibt**, gewinnt (`merge3(..., { prefer: 'local' })`). Es hat den `409` bekommen, weil es als Letztes speichern will. Das ist deterministisch und hängt nicht von Geräteuhren ab (`updatedAt` gibt es nur pro Projekt, nicht pro Einheit). Die Werte des anderen Geräts landen in der Liste „überschrieben“. |
| Undo nach dem Zusammenführen | **Der Verlauf wird geleert** (wie beim Fast-Forward). Er speichert ganze Projekt-Schnappschüsse; Undo würde sonst die übernommenen Änderungen des anderen Geräts zurückdrehen und erneut pushen. |
| Hinweis „überschrieben“ | **Nur auf dem Gerät, das zusammengeführt hat**, pro Projekt im neuen IndexedDB-Store `overwritten`. Ein Eintrag bleibt, bis er zurückgeholt oder ausgeblendet wird, höchstens 50 pro Projekt (die ältesten fallen weg). Nicht im Dokument, damit es nicht wächst. |
| Ungespeicherte Editor-Änderungen | **Der Editor-Stand gilt als „lokal“.** Ist das Projekt geöffnet, liest der Worker den Editor-Zustand statt des Autosaves, führt ihn mit dem Serverstand zusammen und schreibt das Ergebnis in IndexedDB und den Editor. |

### Einheiten und Regeln von `merge3` (`packages/core/src/merge.ts`)

| Einheit | Schlüssel (`MergeUnit`) | Regel |
|---------|-------------------------|-------|
| Projektfeld (Name, Vorlage, Größe, Beschnitt, Fonts, unbekannte Felder) | `field`, `path: [key]` | Gleich → bleibt. Nur eine Seite geändert → übernehmen. Beide verschieden geändert → Gewinner, Konflikt. |
| Exporteinstellung | `field`, `path: ['exportSettings', key]` | wie Feld, pro Schlüssel |
| Titelseite/Rückseite | wie Seite, wenn die ID auf beiden Seiten gleich ist; sonst `field` `['cover']` bzw. `['backCover']` als Ganzes | Rückseite gelöscht vs. geändert → bleibt |
| Seiten-Reihenfolge | `pageOrder` | Einfügungen und Löschungen beider Seiten. Die Reihenfolge der Seite, die die relative Reihenfolge gemeinsamer Seiten geändert hat (bei beiden: Gewinner, Konflikt). Fehlende Seiten kommen hinter ihren Vorgänger aus der anderen Liste. |
| Seiten-Layout | `pageTemplate`, Seiten-ID | wie Feld. Unabhängig vom Slot-Inhalt (ein Template-Wechsel behält die Inhalte). |
| Seitenfarbe (`background`, optional) | `pageBackground`, Seiten-ID | wie Feld, unabhängig vom Layout. Fehlt das Feld, gilt die Farbe der Vorlage (ältere Projekte bleiben unverändert). |
| Slot-Inhalt | `slot`, Seiten-ID + Slot-ID | wie Feld; Bild + Zoom/Pan bzw. Text + Stil sind **ein** Wert. Leeren ist eine Änderung. |
| Bild | `image`, Bild-ID + `metadata`/`group` | Liste = Vereinigung. Ein auf einer Seite gelöschtes Bild bleibt, wenn die andere es geändert hat oder eine Seite des Ergebnisses es verwendet. `used` wird bei Uneinigkeit aus den Seiten neu berechnet (nie ein Konflikt). |
| Eigene Vorlage (`templates`, optional) | `template`, Vorlagen-ID | wie Feld, pro Vorlage; Liste = Vereinigung. Eine auf einer Seite entfernte, auf der anderen unveränderte Kopie fällt weg, außer eine Seite des Ergebnisses nutzt sie. Die API prüft jede Kopie wie eine beim Export gesendete Vorlage (höchstens 500). |
| Löschen vs. Ändern (Seite) | Seiten-ID | Die Änderung gewinnt, die Seite bleibt. |
| `updatedAt` | – | das spätere der beiden |

Drehung, Spiegelung und Farbfilter eines Bildes (`rotation`, `flipX`, `filter`, optional) gehören zum Slot-Inhalt und werden mit ihm als eine Einheit zusammengeführt; beim Verschieben in einen anderen Bildplatz wandern sie mit dem Bild. Die API prüft die Werte (`0/90/180/270`, Boolean, `grayscale`/`sepia`).

- Ohne `base` (nie synchronisiert, z. B. ID schon in der Cloud) ist jeder Unterschied ein Konflikt; nichts geht verloren, Einfügungen beider Seiten bleiben.
- Ein Konflikt ist `{ unit, winner, kept, overwritten, images? }`. `images` enthält Bilder, die der überschriebene Wert braucht, die aber nicht im Ergebnis sind (beim Zurückholen werden sie wieder angelegt).
- `applyMergeConflict(project, conflict)` setzt den überschriebenen Wert in einen (späteren) Projektstand ein und liefert `null`, wenn Seite oder Bild inzwischen fehlen. Die Seitenreihenfolge wird nur für die noch vorhandenen Seiten wiederhergestellt; neue Seiten behalten ihren Platz.

### Sync-Worker (`packages/web/src/sync/engine.ts`)

1. Lokaler Stand = Editor-Zustand, wenn das Projekt offen ist, sonst IndexedDB.
2. `409 conflict` mit Dokument: `merge3(base, lokal, server)`. Das Ergebnis wird lokal gespeichert, mit dem **Serverstand als neuer `base`** und dessen Revision, dann wird es erneut geschrieben (bis zu 5 Versuche pro Durchlauf; zieht der Server währenddessen weiter, wird erneut zusammengeführt). Bricht der Abgleich nach dem Speichern ab, holt der nächste Durchlauf das `PUT` nach, weil Ergebnis ≠ `base`.
3. Vor dem Speichern prüft der Worker, dass der Editor noch dem zusammengeführten Stand entspricht. Hat der Nutzer währenddessen weiter bearbeitet, startet der Durchlauf neu (nichts wird überschrieben).
4. Pull mit lokalen Änderungen: Weil der Editor-Stand ≠ `base` ist, schreibt der Worker zuerst und führt beim `409` zusammen. Ein eigener Merge-Pfad für den Pull ist nicht nötig.
5. Konflikte → Store `overwritten` (IndexedDB v3: `{ id, projectId, at, conflict }`, Index `projectId`). `SyncInfo.overwritten` zählt die offenen Einträge.

### UI (`components/SyncStatus.tsx`, `sync/describe.ts`)

- Im Editor-Kopf neben dem Status: „1 Änderung von einem anderen Gerät überschrieben – ansehen“ bzw. „N Änderungen …“.
- Die Liste nennt pro Eintrag die Einheit („Projektname“, „Seite 3: Text“, „Titelseite: Layout“, „Reihenfolge der Seiten“, „Bild „x.jpg“: Gruppe“, …), den Wert des anderen Geräts und die Zeit. „Zurückholen“ ist eine normale, rückgängig machbare Bearbeitung, die wie jede andere synchronisiert wird. „×“ blendet einen Eintrag aus, „Alle ausblenden“ alle. Fehlt die Seite oder das Bild inzwischen, bleibt der Eintrag mit „nicht mehr vorhanden“.

**Tests:** core 51 Tests (`merge.test.ts`: Felder, Exporteinstellungen, Seiten, Slots, Titelseite/Rückseite, Reihenfolge, Bilder, Löschen vs. Ändern, ohne `base`, `prefer`, Zurückholen). Web: Engine mit simuliertem Server (verschiedene Seiten → beide Änderungen, dieselbe Einheit → Gewinner + Eintrag, Zurückholen als Fast-Forward, Server zieht während des Merges weiter, Seiten auf beiden Geräten hinzugefügt, ohne `base`, Editor-Stand als „lokal“, Editor ändert sich während des Merges), IndexedDB v3, Beschriftungen. E2E `11-cloud-sync.spec.ts`: beide Geräte fügen gleichzeitig eine Seite hinzu → nach dem Abgleich haben beide alle Seiten, kein Hinweis, keine Kopie; beide ändern das Layout derselben Seite → genau ein Gerät zeigt den Hinweis, „Zurückholen“ setzt das Layout des anderen Geräts und synchronisiert es.

**Umgesetzt (18. November 2026).** Restpunkte: ~~Der Hinweis erscheint nur auf dem zusammenführenden Gerät~~ (erledigt, Abschnitt 20). Bei „Löschen vs. Ändern“ bleibt die Seite ohne Hinweis erhalten.

---

## 17. Etappe 5 im Detail: Zweites Gerät

**Ziel:** Ein zweites Gerät arbeitet mit einem Cloud-Projekt, ohne alle Originale zu laden: Es zeigt zuerst Vorschauen vom Server, Originale kommen nur bei Bedarf oder für Projekte, die „Offline verfügbar“ sein sollen. Der Server erzeugt die Vorschauen (auch aus HEIC, Entscheidung 6) und exportiert synchronisierte Projekte direkt aus den Blobs. Die Liste „In der Cloud“ bleibt per `since` aktuell, und ein Projekt lässt sich „Überall löschen“.

### Entscheidungen (18. November 2026, vor Etappe 5)

| Thema | Entscheidung |
|-------|--------------|
| HEIC-Konvertierung | Die vorgebauten sharp-Binaries dekodieren kein HEVC. Der Server ruft deshalb ein **externes Werkzeug** auf, einstellbar per `HEIC_CONVERTER` (`auto`: `heif-dec`, `heif-convert`, `magick`, `convert` in dieser Reihenfolge; oder ein Name; `none`). Das Docker-Image bringt `libheif-examples` (`heif-dec`) mit. Das Ergebnis ist ein JPEG in voller Größe im Cache, aus dem Vorschauen und Export entstehen. Ohne Werkzeug liefert die Vorschau `415` und der Export meldet das Bild als fehlend. |
| Bilder auf dem Zweitgerät | **Vorschau, Original bei Bedarf.** Beim Öffnen werden fehlende Bilder als Vorschau (1024 px) geladen. Originale nur für Projekte mit **„Offline verfügbar halten“** (Schalter pro Projekt, im Sync-Status) oder wenn sie gebraucht werden (Export ohne Server, Sync ausschalten). Entscheidung 7 wird damit präzisiert. Das Gerät, das den Sync einschaltet, hat „Offline verfügbar halten“ an (es hat die Originale), ein Gerät, das ein Projekt aus der Cloud lädt, aus. |
| Tombstone auf einem anderen Gerät | **Ohne lokale Änderungen wird die lokale Kopie entfernt.** Mit lokalen Änderungen (Stand ≠ `base`, offene Uploads) fragt das Gerät: „Wiederherstellen“ (wieder in die Cloud) oder „Auch hier löschen“. |
| Export synchronisierter Projekte | **Auf dem Server aus den Blobs.** Die App synchronisiert zuerst und ruft dann `POST /projects/:id/export` auf; die Originale müssen nicht auf dem Gerät liegen. Gelingt der Abgleich nicht (offline, Uploads offen), exportiert sie wie bisher über `POST /export` und lädt dafür fehlende Originale. Nicht synchronisierte Projekte unverändert. |

### Server

**Konfiguration**

| Variable | Default | Bedeutung |
|----------|---------|-----------|
| `PREVIEW_DIR` | `$DATA_DIR/previews` | Cache für Vorschauen und konvertierte HEIC-Bilder |
| `HEIC_CONVERTER` | `auto` | Werkzeug für HEIC/HEIF (s. o.) |

- `BlobStore.localPath(sha256)`: Pfad im Dateisystem (für sharp und den Export). Ein späteres S3-Backend lädt dafür in eine Temp-Datei.
- `services/image-derivatives.ts`: `heicConverter()` (Erkennung einmal pro Prozess, `execFile` mit Zeitlimit, keine Shell), `decodablePath(sha256, mime)` (Original oder konvertiertes JPEG `…/<sha256>.full.jpg`), `preview(sha256, mime, width)` → Datei `…/<ab>/<sha256>-w<width>.webp`. Erzeugt wird mit `rotate()` (EXIF-Ausrichtung), `resize` „inside“ ohne Vergrößern und WebP q 80 (Transparenz bleibt). sharp übernimmt keine Metadaten, GPS-EXIF fällt also weg (Entscheidung 5). Gleichzeitige Anfragen nach derselben Datei warten auf eine Erzeugung; geschrieben wird per Temp-Datei und `rename`.
- `GET /sync/blobs/:sha256/preview?w=1024`: nur für den Besitzer (sonst 404). Breiten 256, 512, 1024, 2048; andere Werte werden auf die nächste erlaubte Stufe aufgerundet (höchstens 2048), ohne `w` gilt 1024. `ETag: "<sha256>-w<w>"`, `Cache-Control: private, max-age=31536000, immutable`, `If-None-Match` → `304`. `415 {error: 'heic_unsupported'}` ohne Konverter, `422` wenn das Bild nicht lesbar ist.
- `POST /projects/:id/export` für synchronisierte Projekte: Bilder mit `metadata.sha256`, die der Besitzer als Blob hat, zeigen auf `decodablePath` (HEIC wird dabei konvertiert). Andere bleiben leer und erscheinen im Preflight als `IMAGE_MISSING`. Der Body darf zusätzlich `templates` (eigene Seitenvorlagen wie bei `POST /export`) enthalten.
- Der Vorschau-Cache wird mit dem Aufräumjob für Blobs (Etappe 6) bereinigt. Tombstones bleiben bis dahin erhalten (Aufbewahrung ist Entscheidung 13).

### Web

- **Bild-Store:** `StoredImage.preview?: true` markiert eine Vorschau (kein neues Schema, das Feld ist optional). Wo ein Original nötig ist — Upload über die Outbox, `findImagesBySha256` für die Wiederverwendung, `POST /export` —, zählen nur Einträge ohne `preview`. Ein heruntergeladenes Original ersetzt die Vorschau.
- **Engine:** `loadPreviews(projectId)` lädt für Bilder mit Hash und ohne lokalen Eintrag die Vorschau. `downloadOriginals(projectId, imageIds?)` (bisher `downloadMissingImages`) ersetzt Vorschauen und fehlende Einträge durch Originale. `SyncState.offline`: an auf dem Gerät, das den Sync einschaltet, aus auf Geräten, die das Projekt aus der Cloud laden.
- **Auslöser:** Beim Öffnen eines synchronisierten Projekts nach dem Abgleich zuerst `loadPreviews`, dann bei `offline` `downloadOriginals`. „Offline verfügbar halten“ einschalten lädt sofort alle Originale. Sync ausschalten lädt vorher die fehlenden Originale (sonst bliebe ein lokales Projekt mit Vorschauen); scheitert das, wird nicht ausgeschaltet.
- **Liste „In der Cloud“:** `refreshRemoteProjects` merkt sich die vollständige Liste und `serverTime` und fragt danach nur mit `since` ab. Abgefragt wird beim Anzeigen der Startseite, bei `visibilitychange`/`online` und alle 60 s. Tombstones in der Antwort entfernen Einträge aus der Liste und lösen für lokal synchronisierte Projekte die Tombstone-Regel aus.
- **Tombstone-Regel** (`handleRemoteDeleted`, auch bei `410`/`409 deleted` im Abgleich): Keine lokalen Änderungen → lokale Kopie mit Bildern, Sync-Zustand und Outbox entfernen (ist das Projekt offen, zurück zur Startseite mit Hinweis). Sonst `SyncState.remoteDeleted = revision` und im Sync-Status „In der Cloud gelöscht“ mit „Wiederherstellen“ (`PUT` mit der Tombstone-Revision) und „Auch hier löschen“.
- **Löschen:** Bei einem synchronisierten Projekt fragt die App „Nur auf diesem Gerät“ / „Überall (auch in der Cloud)“ / „Abbrechen“. „Überall“ ruft `DELETE /sync/projects/:id` mit `remoteRevision` auf. Bei `409` (inzwischen anderswo geändert) fragt sie noch einmal nach und löscht dann mit der neuen Revision. Erst nach Erfolg wird lokal gelöscht.
- **Export:** `exportProject` nimmt für synchronisierte Projekte den Server-Weg (vorher `syncNow`, muss `idle` ohne lokale Änderungen enden) und schickt Einstellungen und eigene Vorlagen als JSON. Antwort und Downloads wie beim bisherigen Export (`/exports/:id/…`).

**Tests:** API: Vorschau (Breiten, Rundung, Ausrichtung, kein EXIF, Owner-Isolation, ETag/304, Cache-Treffer, HEIC mit gefälschtem und — falls vorhanden — echtem Konverter, `415` ohne Konverter), Export eines synchronisierten Projekts aus Blobs (mit eigenem Template, fehlender Blob → `IMAGE_MISSING`). Web: Engine (Vorschau laden, Original ersetzt Vorschau, Outbox lädt nie Vorschauen hoch, Tombstone mit/ohne lokale Änderungen, Wiederherstellen), `since`-Liste. E2E (Token-Modus, zwei Geräte): B lädt ein Projekt und hat nur Vorschauen, „Offline verfügbar halten“ lädt Originale, Export auf B über den Server, A löscht „Überall“ → B verliert die Kopie bzw. fragt bei lokalen Änderungen.

**Umgesetzt (18. November 2026)**, mit diesen Präzisierungen:

- Commits: `7f2b08d` (API: Vorschau-Route, HEIC, Export aus Blobs), `83f54a0` (Web: Vorschauen, Offline, Überall löschen, Server-Export), dazu E2E und Doku.
- HEIC: Ob sharp eine HEIF-Datei selbst dekodieren kann (AV1/AVIF ja, HEVC nein), prüft der Server mit einer Testdekodierung, nicht über `metadata()` (das gelingt auch bei HEVC). ImageMagick bekommt `-strip`, damit die von libheif schon angewandte Drehung nicht doppelt greift; `heif-dec`/`heif-convert` nummerieren bei mehreren Bildern die Ausgabe (`…-1.jpg`), das wird abgefangen. Erkannt wird `convert`/`magick` nur, wenn `-list format` HEIC lesend führt. Die Testdatei `packages/api/test-fixtures/red-blue.heic` (echtes HEVC, 364 Bytes) erzeugt `scripts/make-heic-fixture.mjs` mit ffmpeg/libx265 und einem minimalen HEIF-Container; der Test mit echtem Konverter läuft nur, wenn einer gefunden wird.
- Export: Für synchronisierte Projekte ersetzt der Server **jeden** `metadata.path` aus dem Dokument (das ein Client geschrieben hat) durch den Blob-Pfad oder leer. Ein Pfad wie `/etc/passwd` im Dokument wird also nie gelesen (Test).
- Vorschau-Antworten bei `415/422` tragen kein `ETag`/`Cache-Control`, damit ein später eingerichteter Konverter wirkt. Vorschauen und konvertierte Dateien liegen unter `PREVIEW_DIR/<ab>/`.
- Web: Ein heruntergeladenes Original ersetzt die Objekt-URL der Vorschau im offenen Editor (ohne den Undo-Verlauf zu leeren). Bilder, die nur als Vorschau vorliegen, überspringt der Browser-Export ganz (auch nicht über ihre Objekt-URL), vorher lädt er die Originale der verwendeten Bilder.
- Die Liste „In der Cloud“ fragt nach dem ersten vollständigen Abruf nur noch mit `since` ab, beim Anzeigen der Startseite, bei `visibilitychange`/`online` und alle 60 s (nur auf der Startseite und erst, wenn ein Abruf geklappt hat). Nach „Überall löschen“ wird die Liste vollständig neu geladen.
- Status „in der Cloud gelöscht“ steht auch auf der Startseite am Projekt; der Sync-Zustand nicht geöffneter Projekte wird dafür beim Laden der Liste gelesen. „Auch hier löschen“ verwirft die lokalen Änderungen.
- Sync ausschalten lädt zuerst die fehlenden Originale; fehlen danach noch welche, bleibt der Sync an und die App sagt, wie viele.
- Tests: API 12 (`sync-preview.test.ts`: Breiten, Ausrichtung, kein EXIF, Transparenz, Cache, gleichzeitige Anfragen, 304, Owner-Isolation, HEIC mit gefälschtem und echtem Konverter, `415`, Export aus Blobs mit eigener Vorlage und ignoriertem Client-Pfad). Web 8 (Engine: Vorschau → Original, Vorschau nie hochladen, Offline, Teil-Download, Tombstone ohne/mit Änderungen, Wiederherstellen, „Überall löschen“ mit `409`, Tombstone aus der Liste). E2E: zweiter Test in `11-cloud-sync.spec.ts` (B hat nur Vorschauen, Export auf dem Server ohne `IMAGE_MISSING`, Offline lädt Originale, B ändert offline während A überall löscht → „Wiederherstellen“, A lädt es wieder, B löscht überall → A entfernt die Kopie mit Hinweis).

**Restpunkte:** ~~Aufräumen von Vorschau-Cache, Tombstones und nicht mehr referenzierten Blobs~~ (erledigt in Etappe 6, Abschnitt 18). Ein Gerät, das „Original bei Bedarf“ nutzt, zeigt beim Zoomen weiterhin die 1024-px-Vorschau. Auf dem importierenden Gerät zeigen Browser außer Safari HEIC-Originale weiterhin nicht an (die Vorschau-Route hilft nur Geräten ohne Original). Aus Etappe 3/4 offen: Originale von Google Photos/immich über deren API holen, ~~Hinweis „überschrieben“ nur auf dem zusammenführenden Gerät~~ (Abschnitt 20), „Löschen vs. Ändern“ ohne Hinweis.

---

## 18. Etappe 6 im Detail: Betrieb

**Ziel:** Ein selbst betriebener Server bleibt ohne Handarbeit sauber und überschaubar: Ein Aufräumjob gibt Speicher frei, den kein Projekt mehr braucht, ein Kontingent begrenzt den Speicher pro Konto, Nutzer können alle ihre Daten herunterladen oder aus der Cloud löschen, und der Betrieb lässt sich per `/metrics` und `/health` überwachen.

### Entscheidungen (18. November 2026, vor Etappe 6)

| Thema | Entscheidung |
|-------|--------------|
| Kontingent (13) | `QUOTA_BYTES` (z. B. `10G`; ohne Angabe unbegrenzt) gilt für alle Konten, `memoryink user quota <name> <Größe\|default\|unlimited>` überschreibt es pro Konto. Gezählt wird die Summe der Originale (`blobs.size`) des Kontos; Dokumente und Vorschauen zählen nicht. |
| Tombstones (13) | Bleiben **90 Tage** (`TOMBSTONE_TTL_DAYS`), dann werden Projektzeile und abgeleitete Tabellen entfernt. Ein Gerät, das länger offline war, bekommt `404` und lädt das Projekt als neu hoch (wie bei einem verlorenen Server-Stand). |
| Bilder gelöschter Projekte | Werden **nach der Schonfrist sofort** freigegeben. „Wiederherstellen“ lädt fehlende Originale über `422 missingBlobs` erneut hoch, wenn das Gerät sie hat. |
| Inaktive Konten (13) | **Nie automatisch löschen.** `user list` zeigt belegten Speicher und letzte Aktivität. |
| Teilen (14) | **Später**, kein Umbau jetzt. |
| Aufräumjob | Im API-Prozess alle `GC_INTERVAL_HOURS` (Default 24, `0` = aus) und per CLI `memoryink gc [--dry-run]`. |
| Vorschau-Cache | Verwaiste Einträge (Blob weg) sofort, dazu Größenlimit `PREVIEW_CACHE_MAX_BYTES` (Default 2 GB): die am längsten nicht gebrauchten zuerst. |
| Konto | Web und CLI: **ZIP-Export** (Dokumente + Originale) und **„Cloud-Daten löschen“** (Projekte, Bilder, Vorschauen; das Konto und das Token bleiben). `memoryink user delete <name>` entfernt das Konto mit allen Daten. |
| Monitoring | `GET /metrics` im Prometheus-Textformat (mit `METRICS_TOKEN` oder nur von Loopback), `GET /health` prüft Datenbank und Speicherverzeichnisse (`503` bei Fehler). |

### Server

**Konfiguration**

| Variable | Default | Bedeutung |
|----------|---------|-----------|
| `QUOTA_BYTES` | unbegrenzt | Speicher pro Konto für Originale; Zahl in Bytes oder mit Einheit `K`/`M`/`G`/`T` (Basis 1024) |
| `GC_INTERVAL_HOURS` | `24` | Aufräumjob im API-Prozess (erster Lauf 10 min nach dem Start), `0` = aus |
| `GC_BLOB_GRACE_HOURS` | `72` | Schonfrist für nicht referenzierte Bilder (Uploads kommen vor dem Dokument; Geräte mit offener Outbox) |
| `TOMBSTONE_TTL_DAYS` | `90` | Aufbewahrung gelöschter Projekte |
| `PREVIEW_CACHE_MAX_BYTES` | `2G` | Obergrenze des Vorschau-Caches (`0` = keine) |
| `METRICS_TOKEN` | — | Bearer-Token für `/metrics`; ohne Angabe nur Anfragen von `127.0.0.1`/`::1` |

**Datenmodell:** `users.quota_bytes` (`NULL` = Default, `-1` = unbegrenzt), `users.data_reset_at` (Zeitpunkt von „Cloud-Daten löschen“), Tabelle `server_meta (key, value)` für das Ergebnis des letzten Aufräumlaufs (gemeinsam für API und CLI).

**Aufräumjob** (`services/gc.ts`, `runGc(options)` → Bericht; `dryRun` zählt nur):

1. **Tombstones** mit `deleted_at` älter als `TOMBSTONE_TTL_DAYS`: Zeilen in `projects`, `pages`, `images` (abgeleitete Tabellen) entfernen.
2. **Blob-Zeilen** pro Owner: referenziert ist ein Hash, wenn ein nicht gelöschtes Projekt des Owners ihn im Dokument hat (`json_each(document, '$.images')` → `metadata.sha256`). Nicht referenzierte Zeilen, die älter als die Schonfrist sind, werden in **einer** `IMMEDIATE`-Transaktion gelöscht (Referenzen werden darin neu bestimmt; ein gleichzeitiges `PUT` sieht danach `422 missingBlobs` und lädt neu hoch).
3. **Dateien:** Hat kein Owner mehr eine Zeile für den Hash, werden Original und alle Ableitungen im Vorschau-Cache gelöscht. Upload und Aufräumen sperren denselben Hash (`BlobLocks`) im API-Prozess, damit eine gerade wiederhochgeladene Datei nicht verschwindet.
4. **Integrität:** Zeilen, deren Datei fehlt, werden entfernt (Log-Warnung, Metrik); Clients bekommen dann `422 missingBlobs` bzw. `missing` und laden neu hoch. Dateien im Store ohne Zeile (älter als die Schonfrist) und `tmp/*.part` älter als 24 h werden gelöscht.
5. **Vorschau-Cache:** Einträge zu Hashes ohne Blob-Zeile weg; danach, solange die Summe über `PREVIEW_CACHE_MAX_BYTES` liegt, die Dateien mit der ältesten Änderungszeit (ein Cache-Treffer setzt sie neu) zuerst.
6. **Sitzungen:** abgelaufene Zeilen in `sessions` entfernen.

Der Bericht (`{ startedAt, durationMs, tombstones, blobRows, blobFiles, blobBytes, previewFiles, previewBytes, danglingRows, orphanFiles, sessions, dryRun }`) wird geloggt und in `server_meta` gespeichert. Läufe im API-Prozess überlappen nie.

**Kontingent:** `PUT /sync/blobs/:sha256` prüft vor dem Lesen (mit `Content-Length`) und nach dem Hashen, ob `belegt + Größe > Kontingent` (nur wenn der Blob für dieses Konto neu ist). Antwort `507 {error: 'quota_exceeded', usedBytes, quotaBytes}`. Bewusst nicht `413`, weil Clients `413` als dauerhafte Ablehnung des Bildes werten.

**Konto-API** (angemeldet, CSRF wie überall):

```
GET    /account             — {user: {name, createdAt}, storage: {usedBytes, quotaBytes|null, blobs, projects}}
GET    /account/export      — ZIP (gestreamt, Content-Disposition), Originale unkomprimiert, ZIP64
DELETE /account/data        — Body {confirm: <Nutzername>} → {projects, blobs, bytes}; setzt data_reset_at
```

- **ZIP-Inhalt:** `account.json` (Name, Anlage, Exportzeit, Speicher), pro nicht gelöschtem Projekt `projects/<Name>-<id>/project.json` (Dokument mit Revision) und `…/images/<Dateiname>` (Original des Blobs; doppelte Namen bekommen `-2`, `-3`). Bilder, die nur in keinem Projekt vorkommen, unter `unassigned/<sha256>.<ext>`. Geschrieben mit `yazl` (Stream, ZIP64).
- **Cloud-Daten löschen:** In einer Transaktion alle Projekte (inkl. Tombstones) und Blob-Zeilen des Kontos entfernen, `data_reset_at = jetzt`; danach Dateien und Vorschauen von Hashes ohne Owner löschen. Die Antworten `GET /sync/projects` (Feld `resetAt`), `404` von `GET /sync/projects/:id` und `409` von `PUT` (ohne Dokument) enthalten `resetAt`, damit andere Geräte erkennen, dass ihr Projekt nicht verloren, sondern bewusst gelöscht wurde.
- **CLI:** `user list` (zusätzlich Speicher/Kontingent/letzte Aktivität = jüngstes `projects.updated_at`/`blobs.created_at`), `user quota <name> <Größe|default|unlimited>`, `user export <name> <datei.zip>`, `user delete <name> --yes` (Konto, Sitzungen, alle Daten), `gc [--dry-run]`, `stats`.

**Monitoring:**

- `GET /health`: `SELECT 1` auf der Datenbank und Schreibprobe in Blob- und Vorschau-Verzeichnis → `200 {status: 'ok', …}` bzw. `503 {status: 'error', checks}`. Öffentlich wie bisher, ohne Kennzahlen.
- `GET /metrics` (öffentlich im Auth-Hook, eigene Prüfung): `memoryink_users{state}`, `memoryink_projects{state="active|deleted"}`, `memoryink_blob_rows`, `memoryink_blob_account_bytes`, `memoryink_blob_files`, `memoryink_preview_cache_bytes`, `memoryink_preview_cache_files`, `memoryink_exports_running`, `memoryink_gc_last_run_timestamp_seconds`, `memoryink_gc_last_duration_seconds`, `memoryink_gc_last_freed_bytes`, `memoryink_gc_dangling_rows`, `memoryink_heic_converter_available`, `memoryink_quota_exceeded_total` (Zähler seit Start), `process_*`-Basiswerte (Speicher, Laufzeit). Die Cache-Größe wird höchstens alle 5 min neu gezählt.

### Web

- **Kontingent:** `uploadBlob` wirft bei `507` einen `QuotaExceededError`. Die Outbox behält den Eintrag (mit Backoff), das Projekt zeigt „Cloud-Speicher voll (x von y belegt)“; das Bild wird nicht wie bei `413` aus dem Dokument genommen.
- **Verlorene/gelöschte Cloud-Kopie:** `404` beim Abgleich bzw. `409` ohne Dokument mit Revision 0 beim Schreiben: Liegt `resetAt` nach `lastSyncAt`, schaltet das Gerät den Sync für das Projekt ab (die lokale Kopie bleibt, Hinweis „Die Cloud-Daten wurden gelöscht – das Projekt ist jetzt nur auf diesem Gerät“). Sonst wird es als neu hochgeladen (bisheriges Verhalten bei `404`, jetzt auch beim Schreiben). Die Liste „In der Cloud“ löst das für alle lokal synchronisierten Projekte mit älterem `lastSyncAt` aus.
- **Konto-Bereich** auf der Startseite (`AccountPanel`, nur wenn angemeldet bzw. bei `none` mit Cloud-Daten): Name, Speicherbalken „x von y“, **„Alle Daten herunterladen (ZIP)“** (Link auf `/account/export`, Cookie per Top-Level-Navigation) und **„Cloud-Daten löschen…“**. Der Dialog verlangt den Nutzernamen. Vorher lädt die App für alle lokal synchronisierten Projekte die fehlenden Originale; fehlen danach welche (nur Vorschau auf diesem Gerät), sagt sie wie viele und verlangt eine zweite Bestätigung. Danach wird der Sync für alle lokalen Projekte ausgeschaltet; die Kopien bleiben als lokale Projekte.

**Tests:** API: Aufräumjob (Schonfrist, Referenz über Dokument, Tombstone-Bilder werden frei, geteilter Hash bei zwei Owners bleibt, Tombstones nach TTL, Vorschau-Cache verwaist und LRU, Integrität, `dryRun`, abgelaufene Sitzungen), Kontingent (`507` vor und nach dem Upload, Dedupe zählt nicht doppelt, Override per Nutzer), Konto (`GET /account`, ZIP-Inhalt mit doppelten Dateinamen, Owner-Isolation, Daten löschen mit falschem/richtigem Namen, `resetAt` in Liste/404/409), `/metrics` (Token, Loopback, Format), `/health` (`503` bei fehlendem Verzeichnis), CLI (`quota`, `delete`, `export`, `gc --dry-run`, `stats`). Web: Engine (`507` hält die Outbox, Reset trennt das Projekt, verlorenes Projekt wird beim Schreiben neu angelegt). E2E: Konto-Bereich zeigt Speicher, ZIP-Download, „Cloud-Daten löschen“ → Projekt bleibt lokal, zweites Gerät trennt sein Projekt ebenfalls.

**Umgesetzt (18. November 2026)**, mit diesen Präzisierungen:

- Commits: `48a1452` (API: Aufräumjob, Kontingent, Konto-Routen, `/metrics`, `/health`, CLI), `b943e51` (Web: Konto-Bereich, `507`, Reset-Erkennung), dazu E2E und Doku.
- `/metrics` ohne `METRICS_TOKEN` nur für Anfragen, deren Socket von Loopback kommt **und** die keinen `X-Forwarded-For`/`Forwarded`/`X-Real-IP`-Header tragen: Ein Reverse-Proxy auf demselben Rechner ließe sonst jede Anfrage lokal aussehen. Metriken: `memoryink_users{state}`, `memoryink_projects{state}`, `memoryink_blob_rows`, `memoryink_blob_account_bytes` (Summe über alle Konten, also Kontingent-Sicht), `memoryink_blob_files` (gespeicherte Dateien nach Dedupe), `memoryink_preview_cache_bytes|files`, `memoryink_exports_running|waiting`, `memoryink_heic_converter_available`, `memoryink_quota_exceeded_total`, `memoryink_gc_last_*`, `memoryink_gc_dangling_rows`, `process_resident_memory_bytes`, `process_heap_used_bytes`, `process_uptime_seconds`. Ungültige Werte von `QUOTA_BYTES` usw. beenden den Start mit einer Meldung.
- Aufräumjob: Abgelaufene Tombstones nehmen `pages`, `images` und `project_documents` per `ON DELETE CASCADE` mit (better-sqlite3 schaltet Fremdschlüssel ein). Die Sperre pro Hash (`BlobLocks`) gilt nur im API-Prozess; läuft `memoryink gc` parallel zur API, bleibt ein sehr kleines Fenster, in dem ein gerade wieder hochgeladenes Original verschwinden kann. Der nächste Lauf entfernt dann die Zeile ohne Datei, und der Client lädt über `422 missingBlobs` neu hoch. Für den Normalfall reicht deshalb der Job im API-Prozess.
- Vorschau-Cache: Ein Cache-Treffer setzt die Änderungszeit neu (`utimes`), auch für umgewandelte HEIC-Dateien (`.full.jpg`), die der Export nutzt.
- Kontingent: geprüft vor dem Lesen des Bodys (`Content-Length`) und nach dem Hashen mit der echten Größe; Bilder, die das Konto schon hat, zählen nicht. Dokumente und Vorschauen zählen nicht.
- „Cloud-Daten löschen“ entfernt alle Projekte des Nutzers (Dokumente, Tombstones, Exportordner). `user delete` macht dasselbe ohne `data_reset_at` und löscht danach Sitzungen und Nutzer.
- ZIP: Projektordner und Dateinamen werden für Dateisysteme bereinigt (`Sommer/Herbst: 2026` → `Sommer_Herbst_ 2026-<id>`), doppelte Bildnamen pro Projekt bekommen `-2`, `-3`; `account.json` listet pro Projekt die Zahl der Bilder und der fehlenden Originale. Originale werden unkomprimiert und lazy aus dem Store gelesen.
- Web: `SyncInfo.quotaFull` steuert den Status „Cloud-Speicher voll“; die Outbox bricht beim ersten `507` ab (die anderen passen auch nicht) und versucht es mit Backoff erneut. `detach` leert die Outbox des Projekts. Der Konto-Bereich erscheint bei `none` nur, wenn der Server Daten des Nutzers `local` hat.
- Tests: API 21 (`ops.test.ts`: Konfiguration, Aufräumjob mit Schonfrist, Probelauf, Tombstone-Bilder, geteilter Hash, Wiederherstellen nach dem Aufräumen → `422`, Tombstone-TTL, Vorschau-Cache verwaist und LRU, Zeilen ohne Datei, verwaiste/temporäre Dateien und Sitzungen, Kontingent mit Dedupe und Override, `GET /account`, ZIP-Inhalt mit `unzip`, Owner-Isolation, Löschen mit Bestätigung, `resetAt` in Liste/`404`/`409`, `/health` mit `503`, `/metrics` lokal/Proxy/remote/Token; `cli.test.ts`: `quota`, `export`, `delete --yes`, `gc`, `stats`). Web 4 (Engine: `507` hält die Outbox und endet später, Reset trennt beim Push und beim Pull, verlorenes Projekt wird neu angelegt, älterer Reset trennt nicht). E2E: `12-account.spec.ts` (eigener Nutzer `e2e-konto`: Speicheranzeige, ZIP-Download, Gerät B lädt, A löscht die Cloud-Daten, B trennt sein Projekt mit Hinweis). Nebenbei: Race in `01-import.spec.ts` (IndexedDB wurde vor dem Speichern gelesen) behoben.

**Restpunkte:** ~~Import eines Konto-ZIPs (Wiederherstellen auf einem neuen Server)~~ (erledigt, Abschnitt 19). `memoryink gc` teilt die Sperre nicht mit einer laufenden API (s. o.). OIDC-Anmeldung (Entscheidung 2) und ein S3-Backend (Entscheidung 12) stehen aus. Aus Etappe 5 offen: Zoom zeigt auf Geräten ohne Original die 1024-px-Vorschau, HEIC-Originale auf dem importierenden Gerät (außer Safari) ohne Anzeige; aus Etappe 3/4: Originale von Google Photos/immich über deren API, ~~Hinweis „überschrieben“ nur auf dem zusammenführenden Gerät~~ (Abschnitt 20), „Löschen vs. Ändern“ ohne Hinweis.

---

## 19. Konto-Import (ZIP wieder einspielen)

**Ziel:** Das ZIP aus „Alle Daten herunterladen“ (`GET /account/export`, Abschnitt 18) lässt sich wieder einspielen: nach „Cloud-Daten löschen“, auf einem neuen Server oder in ein anderes Konto. Geräte, die den exportierten Stand kennen, machen danach ohne Zusammenführen weiter.

### Entscheidungen (18. November 2026)

| Thema | Entscheidung |
|-------|--------------|
| Wege | CLI `memoryink user import <name> <datei.zip>` (auch für den impliziten Nutzer `local`) und Web „Aus ZIP wiederherstellen …“ (`POST /account/import`). |
| Vorhandene Projekte | Ein Projekt, das das Konto schon hat (auch ein altes Einzel-Endpunkt-Projekt), bleibt **unverändert**. Ein Tombstone des Kontos wird **wiederbelebt**. Gehört die ID einem anderen Konto, bekommt das Projekt eine **neue ID** (Revision 1). |
| Kontingent | Der Web-Import prüft vorab und lehnt mit `507 {error: 'quota_exceeded', neededBytes, usedBytes, quotaBytes}` ab, ohne etwas einzuspielen. Die CLI importiert trotzdem und meldet „Kontingent überschritten“. |

### Server

- `services/account-import.ts`, `importAccountZip(ownerId, zipPath, options)` → Bericht `{ sourceUser, exportedAt, projects: [{id, name, result: created|revived|exists|renamed|invalid, newId?, missingImages?, error?}], images: {imported, existing, invalid, bytes}, warnings, overQuota }`. Gelesen wird mit `yauzl` (wahlfreier Zugriff, ZIP64).
- **Prüfung:** `account.json` mit `format: 'memoryink-account-export'` und `version ≤ 1` (sonst `400 not_an_export` bzw. `unsupported_version`, keine ZIP-Datei → `invalid_zip`). Jedes `projects/*/project.json` wird wie ein `PUT` geprüft (`validateDocument`, `SYNC_DOC_MAX_BYTES`); fehlerhafte Projekte erscheinen als `invalid` im Bericht.
- **Originale:** Dateinamen zählen nicht. Pass 1 hasht alle Einträge unter `projects/*/images/` und `unassigned/` (Größenlimit `BLOB_MAX_BYTES` auch beim Entpacken, gegen ZIP-Bomben). Daraus folgen die Bilder, die dem Konto fehlen, und der Platzbedarf fürs Kontingent. Pass 2 entpackt nur diese in eine Temp-Datei im Blob-Store, prüft den Hash erneut, bestimmt den Typ **aus dem Inhalt** (`detectImage`: sharp-Format, bei HEIF die ISO-BMFF-Marke; die Endung entscheidet nur zwischen HEIC und HEIF) und legt sie wie ein Upload unter derselben Sperre (`BlobLocks`) ab. Nicht lesbare Dateien zählen als `invalid`; volle Platte und ähnliche Fehler brechen ab.
- **Dokumente** kommen nach den Originalen (`importDocument`): Die **exportierte Revision bleibt erhalten** (ein wiederbelebter Tombstone bekommt `max(exportiert, Tombstone + 1)`), `updated_at` ist der Importzeitpunkt (damit die Liste mit `since` sie meldet). Bilder ohne Original im ZIP sind erlaubt (`missingImages`); Geräte, die das Original haben, laden es beim nächsten Abgleich über `422 missingBlobs` hoch.
- **Route** `POST /account/import`: Body `application/zip` (auch `x-zip-compressed`, `octet-stream`), gestreamt in eine Temp-Datei, höchstens `IMPORT_MAX_BYTES` (Default `20G`, `413`). Ein Import pro Konto gleichzeitig (`409 import_running`). Die Temp-Datei wird immer gelöscht. Antwort: der Bericht.
- Die Prüfung von Bildtypen (`inspectImage`, `BLOB_MIME_TYPES`) liegt jetzt in `services/image-inspect.ts` und wird von Upload und Import geteilt.

### Web

- Konto-Bereich: **„Aus ZIP wiederherstellen …“** → Dateiauswahl → Dialog mit Dateiname und Größe → „Importieren“ (Upload per `XMLHttpRequest` mit Fortschritt, danach „Wird eingespielt …“). Der Bericht nennt importierte und unveränderte Projekte, neue IDs, Bilder ohne Original und Fehlerhaftes; Fehler (`507`, kein Export, zu groß) als Klartext.
- **Lokale Kopien:** Liegen importierte Projekte (created/revived) mit derselben ID ohne Synchronisation auf dem Gerät (typisch nach „Cloud-Daten löschen“), bietet der Dialog **„Wieder verbinden“**: Der Sync wird eingeschaltet, der erste Abgleich führt beide Stände zusammen (gleicher Inhalt → sofort synchron). Danach wird die Liste „In der Cloud“ vollständig neu geladen.
- Bei `MEMORYINK_AUTH=none` erscheint der Konto-Bereich erst, wenn der Server Daten hat; ein leerer Server wird dort per `memoryink user import local <datei.zip>` befüllt.

**Tests:** API 13 (`account-import.test.ts`: Wiederherstellen nach „Cloud-Daten löschen“ mit Revisionen und Bildinhalt, zweiter Import ändert nichts, Tombstone wird wiederbelebt, fremde ID → neue ID, `507` ohne Teilimport, kein Export/kaputtes ZIP/neuere Version/falscher Typ, `401`/`403`, kaputte Einträge und Bilder ohne Original, `IMPORT_MAX_BYTES` ohne Temp-Reste, CLI über dem Kontingent, `user import local`, `detectImage` für AVIF/HEIC/HEIF/PNG). E2E: `12-account.spec.ts` spielt nach dem Löschen das heruntergeladene ZIP wieder ein, verbindet die lokale Kopie wieder und prüft, dass ein zweiter Import nichts ändert. Der Test leert das Konto vorher per API (`E2E_TOKEN_API`, Default `http://localhost:3903`).

**Restpunkte:** Der Import läuft synchron in einer Anfrage; bei sehr großen ZIPs hinter einem Reverse-Proxy dessen Zeitlimits (Upload und Antwort) anheben. Projekte mit neuer ID verlieren die Verbindung zu lokalen Kopien mit der alten ID.

---

## 20. Hinweis „überschrieben“ auf allen Geräten

**Ziel:** Bisher sah nur das Gerät, das zusammengeführt und gewonnen hat, „N Änderungen von einem anderen Gerät überschrieben“ (Entscheidung 4, Abschnitt 16). Das Gerät, dessen Änderung verloren ging, erfuhr davon nichts. Jetzt bekommen alle anderen Geräte den Hinweis über den Server und können die überschriebene Fassung ebenso zurückholen oder ausblenden.

### Server

- Tabelle `sync_conflicts (id, project_id → projects ON DELETE CASCADE, revision, device_id, created_at, conflict)`, eine Zeile pro überschriebener Einheit.
- `PUT /sync/projects/:id` nimmt optional `overwritten: MergeConflict[]` an. Gespeichert wird nur bei Erfolg, mit der neuen Revision und der `deviceId`. Einträge, die kein Objekt mit `unit` sind oder größer als 64 KB, werden still verworfen (der Hinweis ist eine Hilfe, kein Grund, das Speichern abzulehnen). Höchstens 50 pro Projekt bleiben (die ältesten fallen weg). Das Body-Limit des PUT ist um diesen Platz größer; die Dokumentgrenze (`SYNC_DOC_MAX_BYTES`) gilt unverändert für das Dokument allein.
- `GET /sync/projects/:id?conflictsAfter=<id>` liefert zusätzlich `conflicts: [{id, revision, deviceId, at, conflict}]` (jünger als 30 Tage, älteste zuerst). Ein `409` mit Dokument enthält alle gespeicherten. `304` bleibt ohne Body: Hinweise entstehen nur mit einer neuen Revision.
- „Überall löschen“ (Tombstone) entfernt die Hinweise des Projekts, der Aufräumjob die über 30 Tage alten (Bericht: „Alte Überschrieben-Hinweise“).

### Web

- Die Engine sammelt die Konflikte aller Zusammenführungen eines Durchlaufs und schickt sie mit dem erfolgreichen `PUT`.
- `SyncState.lastConflictId`: die höchste Hinweis-ID, die das Gerät kennt. Beim Pull (`conflictsAfter`) und beim `409` übernimmt es neue Einträge **anderer** Geräte (`deviceId` ≠ eigene) in den Store `overwritten`, markiert mit `remote: true`. Ist `lastConflictId` noch nicht gesetzt (Projekt aus der Zeit vor dieser Funktion, Sync neu eingeschaltet für ein Projekt, das schon in der Cloud ist), setzt die erste Antwort nur die Position; alte Hinweise gelten als Geschichte. Ein Projekt, das das Gerät selbst anlegt, beginnt bei 0; ein aus der Cloud geladenes beim neuesten Hinweis.
- UI: „N Änderungen auf einem anderen Gerät überschrieben – ansehen“ (nur Hinweise vom Server), „… von einem anderen Gerät …“ (nur eigene Zusammenführungen) bzw. „… beim Zusammenführen …“ (gemischt). In der Liste steht bei Server-Hinweisen „Überschrieben auf einem anderen Gerät: <Wert>“; „Zurückholen“ setzt die überschriebene Fassung (meist die dieses Geräts) wieder ein.

**Tests:** API 2 (`sync-projects.test.ts`: Speichern mit `deviceId`, verworfene ungültige/zu große Einträge, `conflictsAfter`, `409` mit Hinweisen, Owner-Isolation, Grenze 50, Ablauf nach 30 Tagen, Löschen mit dem Projekt). Web 2 (Engine: Hinweis eines anderen Geräts wird übernommen und lässt sich zurückholen, eigene Hinweise kommen nicht doppelt, ein geladenes Projekt startet ohne alte Hinweise). E2E: `11-cloud-sync.spec.ts` prüft, dass das unterlegene Gerät „1 Änderung auf einem anderen Gerät überschrieben“ sieht und ausblenden kann.

**Restpunkte:** Ein Gerät, das länger als 30 Tage nicht abgeglichen hat, bekommt ältere Hinweise nicht mehr. Ein Hinweis bleibt auch dann stehen, wenn die überschriebene Fassung inzwischen auf anderem Weg zurückgekommen ist.
