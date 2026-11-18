# Cloud-Synchronisation

Stand: 18. November 2026 · Status: **umgesetzt** (Etappen 1–6, Konto-Import, Hinweis „überschrieben“ auf allen Geräten, Vorlagen-Bibliothek)

Projekte und Originalbilder liegen in der Web-App lokal in IndexedDB. Pro Projekt lässt sich „In der Cloud sichern“ einschalten: Dann gleicht ein Sync-Worker das Projekt als Dokument mit Revisionen und die Bilder inhaltsadressiert mit der API ab. Dieses Dokument beschreibt Verfahren, Schnittstellen und Entscheidungen. Bedienung und Konfiguration stehen im [README](../README.md) („Anmeldung“, „In der Cloud sichern“, „Betrieb“, „API-Referenz“).

---

## 1. Ziele und Nicht-Ziele

**Ziele**

- Ein Projekt auf mehreren Geräten bearbeiten (z. B. Bilder am Laptop importieren, am Tablet gestalten).
- Datensicherung: Projekt und Originalbilder liegen zusätzlich auf dem Server.
- Serverseitiger Export (`POST /projects/:id/export`) ohne erneuten Bild-Upload.
- **Local-first:** Ohne Konto bzw. ohne Server funktioniert alles. Offline-Bearbeitung ist auch bei synchronisierten Projekten möglich.

**Nicht-Ziele**

- Echtzeit-Kollaboration mehrerer Personen gleichzeitig (Cursor, Live-Merge per CRDT).
- Teilen per Link oder Rechte für Dritte (Entscheidung 14: später).
- Synchronisation der Cloud-Import-Quellen (immich, Google Photos …). Synchronisiert werden nur die importierten Bilder.

---

## 2. Grundprinzip

```
┌──────────── Browser ────────────┐            ┌──────────── Server ───────────┐
│ Editor ⇄ Zustand-Store          │            │                               │
│        ⇣ Autosave (500 ms)      │            │  projects (+ owner, revision) │
│ IndexedDB: projects, images,    │  Push/Pull │  project_documents (JSON)     │
│   sync, outbox, overwritten ────┼──────────► │  blobs (sha256, Dateisystem)  │
│ Sync-Worker (Hintergrund)  ◄────┼─────────── │  users, sessions (SQLite)     │
└─────────────────────────────────┘            └───────────────────────────────┘
```

1. **IndexedDB ist die Quelle für die UI.** Der Editor liest und schreibt nie direkt gegen den Server.
2. **Sync ist pro Projekt einschaltbar** (Entscheidung 3). Nicht synchronisierte Projekte bleiben rein lokal.
3. **Das Projekt wird als Dokument synchronisiert** (ganzes `BookProject`-JSON mit Revisionsnummer). Es ist klein (KB bis wenige hundert KB); Bilder werden getrennt übertragen.
4. **Bilder sind inhaltsadressiert** (SHA-256 des Originals). Upload ist idempotent, Dedupe gibt es gratis.
5. **Optimistische Nebenläufigkeit:** Jeder Schreibvorgang nennt die Revision, auf der er basiert. Weicht sie ab, antwortet der Server mit `409`, und der Client führt nach Einheiten zusammen (Abschnitt 7).

---

## 3. Datenmodell

### Client (IndexedDB `memoryink`, Version 3)

| Store | Inhalt |
|-------|--------|
| `projects` | `{ id, name, updatedAt, data: JSON }` (Autosave des ganzen Projekts, 500 ms entprellt) |
| `images` | `{ id, projectId, blob, filename, mimeType, width, height, sha256, preview? }`, Indizes `projectId`, `sha256`. `preview: true` markiert eine Server-Vorschau statt des Originals. |
| `sync` | key `projectId`: `{ enabled, remoteRevision, base (JSON des zuletzt synchronisierten Stands), lastSyncAt, status, offline, remoteDeleted?, lastConflictId?, … }` |
| `outbox` | ausstehende Aufträge `{ id, projectId, kind: 'upload-blob', imageId?, sha256?, attempts, nextTryAt, lastError? }` (pro Projekt jeder Blob einmal; Backoff 1 s … 5 min) |
| `overwritten` | Hinweise „überschrieben“ `{ id, projectId, at, conflict, remote? }`, höchstens 50 pro Projekt |

IDs vergibt der Client (`generateId()`); der Server übernimmt sie, ein ID-Mapping gibt es nicht. Die Geräte-ID steht in `localStorage` (`memoryink:device`).

### Server (SQLite, Migration beim Start in `packages/api/src/db/schema.ts`)

| Tabelle | Inhalt |
|---------|--------|
| `users` | `id, name UNIQUE, token_hash, created_at, revoked_at, quota_bytes, data_reset_at`; dazu der implizite Nutzer `local` |
| `sessions` | persistente Sitzungen (Store für `@fastify/session`) |
| `projects` | `id, owner_id, revision, deleted_at` und Listenspalten (`name`, `book_template_id`, `size_*`, `bleed`, `fonts`, `updated_at`), beim Schreiben aus dem Dokument nachgeführt |
| `project_documents` | maßgebliches `BookProject`-JSON: `project_id → projects ON DELETE CASCADE, revision, document, updated_at, updated_by_device` |
| `blobs` | `owner_id, sha256, size, mime_type, width, height, created_at`, PK `(owner_id, sha256)`; die Datei liegt pro Inhalt nur einmal im `BlobStore` |
| `sync_conflicts` | Hinweise „überschrieben“ für andere Geräte (Abschnitt 7) |
| `server_meta` | Bericht des letzten Aufräumlaufs |
| `template_libraries` | eigene Vorlagen pro Konto: `owner_id PK, revision, document (JSON { pageTemplates, bookTemplates }), updated_at, updated_by_device` (Abschnitt 8a) |

Projekte entstehen nur über `PUT /sync/projects/:id` und haben immer einen Besitzer. Die frühere feingranulare Projekt-API (`/projects` anlegen/ändern, `/pages`, `/cover`, `/back-cover`, `/upload`, `/uploads/*`) ist entfernt; die Migration löscht Projekte, die nie per Sync geschrieben wurden (`revision = 0`) oder keinen Besitzer haben, sowie die Tabellen `pages` und `images`.

---

## 4. Anmeldung und Besitz

| Variable | Werte | Bedeutung |
|----------|-------|-----------|
| `MEMORYINK_AUTH` | `none` (Default), `token`, `proxy` | `none`: alle Anfragen laufen als Nutzer `local` (Warnung im Log) |
| `MEMORYINK_AUTH_HEADER` | Default `Remote-User` | Header mit dem Nutzernamen bei `proxy` (Authelia, Authentik, oauth2-proxy) |
| `MEMORYINK_TRUSTED_PROXIES` | IPs/CIDRs, Pflicht bei `proxy` | Nur von diesen Adressen gilt der Header |
| `CORS_ORIGINS` | kommagetrennte Origins | ohne Angabe: dieselbe Origin bzw. `http://localhost:*` im Dev-Betrieb |
| `SESSION_SECRET` | ≥ 32 Zeichen | ohne Angabe gelten Anmeldungen nur bis zum Neustart |
| `COOKIE_SECURE` | `auto` (Default), `true`, `false` | `auto`: Secure nur bei HTTPS (auch per `X-Forwarded-Proto` eines vertrauenswürdigen Proxys) |

- **Nutzer:** CLI `memoryink user add|list|revoke|quota|export|import|delete` (`packages/api/src/cli.ts`). Das Token wird einmal ausgegeben, gespeichert wird nur sein SHA-256-Hash. Bei `proxy` entstehen Nutzer beim ersten Aufruf mit dem Header.
- **Login:** `POST /session { token }` (zeitkonstanter Vergleich, Rate-Limit, neue Session-ID) oder `Authorization: Bearer <token>` für Skripte. Ein ungültiges Bearer-Token fällt nie auf das Cookie zurück. Widerrufene Nutzer verlieren Token und Sitzungen sofort.
- **Auth-Hook** (`plugins/auth.ts`, auf der Root-Instanz): Alle Routen außer `GET /health`, `GET /`, `GET /export/presets`, `/session` und `GET /metrics` (eigene Prüfung) verlangen einen Nutzer. Der Hook prüft auch den Besitz: Fremde Projekte unter `/projects/:id…` und `/exports/:id/…` ergeben **404** (nicht 403). Temporäre Exporte (`/tmp-exports`) sind an den Nutzer gebunden, nicht an die Session.
- **CSRF:** Schreibende Anfragen mit Cookie verlangen im `token`- und `proxy`-Modus den Header `X-MemoryInk-Client: web` (auch der Login); mit Bearer-Token und im `none`-Modus entfällt er.
- **Daten von `local` übernehmen** (Entscheidung 8, `adoptLocalData` in `services/user-service.ts`): Wird die Anmeldung nachträglich eingeschaltet, gehen beim Start und bei jedem Login die Projekte **und** die hochgeladenen Bilder von `local` an den ersten angelegten aktiven Nutzer; Bilder, die er schon hat, bleiben einmal erhalten. Ohne Nutzer ändert sich nichts.
- **Web:** `GET /session` liefert `authMode`. Bei `token` erscheint vor Export und Sync ein Login-Dialog; alle API-Aufrufe laufen mit `credentials: 'include'` und dem CSRF-Header.

---

## 5. Bilder

| Variable | Default | Bedeutung |
|----------|---------|-----------|
| `BLOB_DIR` | `$DATA_DIR/blobs` | Ablage der Originale (`<ab>/<cd>/<sha256>`) |
| `BLOB_MAX_BYTES` | 50 MB | größte Bilddatei |
| `UPLOAD_RATE_LIMIT` | 600 pro Minute | Uploads pro Nutzer (`PUT /sync/blobs/:sha256`, `POST /export`) |
| `PREVIEW_DIR` | `$DATA_DIR/previews` | Cache für Vorschauen und umgewandelte HEIC-Bilder |
| `HEIC_CONVERTER` | `auto` | `heif-dec`, `heif-convert`, `magick`, `convert` (in dieser Reihenfolge), ein Name oder `none` |

- **Hash beim Import:** `crypto.subtle.digest('SHA-256')` parallel zu Abmessungen und EXIF. Bilder aus Cloud-Importen bekommen ihn, wenn der Sync-Worker sie über ihre URL lädt (Google Photos liefert dabei die 800-px-Vorschau des Proxys, immich nur in der Sitzung des Imports).
- **Originale** werden unverändert hochgeladen (Entscheidung 5). GPS-EXIF bleibt im Original und fällt in Vorschauen weg.
- `POST /sync/blobs/missing { sha256[] }` (höchstens 1000) → `{ missing }`: was **dieser Nutzer** noch nicht hat. Den Hash zu kennen reicht nie; jeder Nutzer lädt einen Inhalt einmal selbst hoch.
- `PUT /sync/blobs/:sha256` (Rohdaten, `Content-Type` `image/jpeg|png|webp|gif|avif|tiff|heic|heif`): gestreamt in eine Temp-Datei, dabei gehasht, atomar per `rename` abgelegt. `201` neu, `200` schon vorhanden, `400` ungültiger Hash oder leer, `413` zu groß, `415` falscher oder nicht lesbarer Typ (Format aus dem Inhalt, HEIF als ISO-BMFF-Container), `422` Hash stimmt nicht, `507` Kontingent. Abmessungen bestimmt der Server (sharp, mit EXIF-Ausrichtung).
- `GET /sync/blobs/:sha256` (auch `HEAD`): Original nur für den Besitzer, `ETag: "<sha256>"`, `immutable`, `If-None-Match` → `304`.
- `GET /sync/blobs/:sha256/preview?w=1024`: WebP in 256/512/1024/2048 px (aufgerundet), ohne Metadaten, gecacht; gleichzeitige Anfragen warten auf eine Erzeugung. HEIC dekodiert ein externes Werkzeug (sharp kann kein HEVC; geprüft per Testdekodierung), ohne Werkzeug `415 heic_unsupported`. Antworten mit `415/422` werden nicht gecacht.
- **Lehnt der Server ein Original ab** (`413/415/422`), wird das Projekt ohne dieses Original synchronisiert (auf anderen Geräten fehlt das Bild), statt den Abgleich zu blockieren.

---

## 6. Dokument-Sync

| Variable | Default | Bedeutung |
|----------|---------|-----------|
| `SYNC_DOC_MAX_BYTES` | 2 MB | größtes Projekt-Dokument (`413`) |

```
GET    /sync/projects?since=<ISO>     — { projects: [{id, name, revision, updatedAt, deleted}], serverTime, resetAt }
GET    /sync/projects/:id             — { id, revision, document, updatedAt, conflicts? }  (ETag, If-None-Match → 304)
PUT    /sync/projects/:id             — { document, baseRevision, deviceId?, overwritten? } bzw. If-Match
DELETE /sync/projects/:id             — If-Match → Tombstone
POST   /projects/:id/export           — Export eines synchronisierten Projekts aus den Blobs
```

- **Liste:** eigene Projekte mit `revision > 0` seit `since`, inklusive Tombstones. Der Client merkt sich `serverTime`, nicht die eigene Uhr.
- **PUT:** Validierung in `services/document-service.ts`: `document.id` = `:id`, IDs nach `^[A-Za-z0-9_-]{1,64}$` und eindeutig, Template-IDs, Slot-Inhalte (`parsePageContent`), eigene Vorlagen (`validatePageTemplate`, höchstens 500), höchstens 2000 Seiten und 10 000 Bilder, sonst `400 {errors}`. Neues Projekt → `201 {revision: 1}`; ID eines anderen Nutzers → `409 id_taken`; Revision passt → `200 {revision: n+1}`, sonst `409 {error: 'conflict', revision, document, conflicts}`. Jedes Bild mit `sha256` muss als Blob des Nutzers vorliegen (`422 {missingBlobs}`); Bilder ohne Hash sind erlaubt. Ohne `baseRevision` und `If-Match` → `428`, widersprüchlich → `400`. Ein PUT mit der Revision eines Tombstones stellt das Projekt wieder her, sonst `410`.
- **DELETE:** Tombstone (`deleted_at`, Revision + 1, Dokument und Hinweise weg), `409` bei falscher Revision, `428` ohne `If-Match`. `GET` auf ein gelöschtes Projekt → `410 {revision, deleted: true}`.
- **Export:** Für synchronisierte Projekte ersetzt der Server jeden `metadata.path` des Dokuments durch den Blob-Pfad (HEIC umgewandelt) oder leer — ein Pfad aus dem Dokument wird nie gelesen. Fehlende Originale erscheinen im Preflight als `IMAGE_MISSING`. Eigene Seitenvorlagen kommen aus `project.templates` und dem Body (`templates`).

**Sync-Worker** (`packages/web/src/sync/engine.ts` mit injizierten Abhängigkeiten; `sync/runtime.ts` für Auslöser und UI-Zustand), ein Durchlauf pro Projekt, nie zwei gleichzeitig:

1. Lokaler Stand = Editor-Zustand, wenn das Projekt offen ist, sonst IndexedDB. Fehlende Hashes nachrechnen, Cloud-Import-Bilder laden.
2. `missing` für Bilder abfragen, die seit `base` neu sind; fehlende Blobs in die Outbox, Outbox abarbeiten. Stehen Uploads aus, endet der Durchlauf mit `pending`.
3. Lokal geändert (kanonisches JSON ≠ `base`) → `PUT` mit `remoteRevision`. `422` → Blobs nachreichen, einmal erneut. `409` → zusammenführen (Abschnitt 7).
4. Nicht geändert → `GET` mit `If-None-Match`. Neuere Revision → übernehmen (Fast-Forward), auch in den offenen Editor (der Undo-Verlauf wird geleert).

Auslöser: nach jedem Autosave (gebündelt, 2 s), beim Öffnen, bei `online`/`visibilitychange` und alle 60 s, solange ein synchronisiertes Projekt offen ist. Der Status im Editor-Kopf (`components/SyncStatus.tsx`) zeigt „Nur lokal“ mit „In der Cloud sichern“, „Synchronisiert“, „Wird synchronisiert …“, offene Uploads, „Cloud-Speicher voll“ und Fehler mit „Anmelden“ bzw. „Erneut versuchen“.

---

## 7. Zusammenführen

Bei `409` führt der Worker `merge3(base, lokal, server, { prefer: 'local' })` aus (`packages/core/src/merge.ts`), speichert das Ergebnis mit dem **Serverstand als neuer `base`** und schreibt erneut (bis zu 5 Versuche; zieht der Server weiter, wird erneut zusammengeführt). Hat der Nutzer währenddessen weiter bearbeitet, beginnt der Durchlauf neu. Der Undo-Verlauf wird geleert.

| Einheit | Schlüssel (`MergeUnit`) | Regel |
|---------|-------------------------|-------|
| Projektfeld (Name, Vorlage, Größe, Beschnitt, Fonts, unbekannte Felder) | `field`, `[key]` | Nur eine Seite geändert → übernehmen. Beide verschieden → Gewinner, Konflikt. |
| Exporteinstellung | `field`, `['exportSettings', key]` | wie Feld, pro Schlüssel |
| Titelseite/Rückseite | wie Seite bei gleicher ID, sonst `field` als Ganzes | Rückseite gelöscht vs. geändert → bleibt |
| Seiten-Reihenfolge | `pageOrder` | Einfügungen und Löschungen beider Seiten; die Reihenfolge der Seite, die gemeinsame Seiten umsortiert hat |
| Seiten-Layout | `pageTemplate`, Seiten-ID | wie Feld, unabhängig vom Slot-Inhalt |
| Seitenfarbe | `pageBackground`, Seiten-ID | wie Feld |
| Slot-Inhalt | `slot`, Seiten-ID + Slot-ID | wie Feld; Bild mit Zoom/Pan/Drehung/Spiegelung/Filter/Einpassung bzw. Text mit Stil ist **ein** Wert |
| Bild | `image`, Bild-ID | Vereinigung; ein gelöschtes Bild bleibt, wenn die andere Seite es geändert hat oder eine Seite es verwendet; `used` wird neu berechnet |
| Eigene Vorlage (`templates`) | `template`, Vorlagen-ID | wie Feld; entfernte, unveränderte Kopien fallen weg, außer eine Seite nutzt sie |
| Löschen vs. Ändern (Seite) | Seiten-ID | Die Änderung gewinnt, die Seite bleibt (ohne Hinweis). |

- „Zuletzt gespeichert gewinnt“ heißt: das Gerät, das gerade zusammenführt und schreibt (Entscheidung 4). Ohne `base` ist jeder Unterschied ein Konflikt; nichts geht verloren.
- Ein Konflikt `{ unit, winner, kept, overwritten, images? }` landet im Store `overwritten`. Im Editor-Kopf erscheint „N Änderungen von einem anderen Gerät überschrieben – ansehen“; die Liste nennt Einheit, Wert und Zeit. „Zurückholen“ (`applyMergeConflict`) ist eine normale, rückgängig machbare Bearbeitung; „×“ bzw. „Alle ausblenden“ blendet aus.
- **Auf allen Geräten:** Der Worker schickt die Konflikte mit dem erfolgreichen `PUT` (`overwritten`). Der Server speichert sie in `sync_conflicts` (ungültige oder über 64 KB große still verworfen, höchstens 50 pro Projekt, 30 Tage) und liefert sie per `GET …?conflictsAfter=<id>` und im `409`. Andere Geräte übernehmen Einträge mit fremder `deviceId` als `remote: true` („… auf einem anderen Gerät überschrieben“). `SyncState.lastConflictId` merkt die Position; ein aus der Cloud geladenes Projekt beginnt beim neuesten Hinweis.

---

## 8. Zweites Gerät

- **Liste „In der Cloud“** (`SavedProjects.tsx`): Projekte, die auf dem Gerät fehlen, mit „Laden“. Nach dem ersten vollständigen Abruf nur noch per `since` — beim Anzeigen der Startseite, bei `visibilitychange`/`online` und alle 60 s.
- **Vorschau, Original bei Bedarf** (Entscheidung 7): Beim Öffnen lädt `loadPreviews` fehlende Bilder als 1024-px-Vorschau. Originale lädt `downloadOriginals` für Projekte mit **„Offline verfügbar halten“** (an auf dem Gerät, das den Sync einschaltet, aus auf Geräten, die laden), vor dem Browser-Export und vor dem Ausschalten des Syncs (fehlen danach welche, bleibt der Sync an). Vorschauen werden nie hochgeladen.
- **Export** synchronisierter Projekte läuft nach einem Abgleich auf dem Server (`POST /projects/:id/export`); gelingt der Abgleich nicht, über `POST /export` mit lokal geladenen Originalen.
- **Löschen:** „Nur auf diesem Gerät“ / „Überall (auch in der Cloud)“; bei `409` fragt die App erneut und löscht mit der neuen Revision. Ein Tombstone entfernt auf anderen Geräten die Kopie, wenn sie keine lokalen Änderungen hat (ein offenes Projekt kehrt mit Hinweis zur Startseite zurück); sonst „In der Cloud gelöscht“ mit „Wiederherstellen“ und „Auch hier löschen“.

---

## 8a. Vorlagen-Bibliothek

Eigene Seitenvorlagen (`memoryink:templates`) und eigene Buch-Templates (`memoryink:book-templates`) liegen im Browser in `localStorage` und werden **automatisch** mit dem Konto abgeglichen, sobald der Server erreichbar und man angemeldet ist (bei `none` immer, als Nutzer `local`). Es gibt keinen Schalter; Projekte behalten ihre Kopien (`project.templates`) unabhängig davon.

```
GET /sync/library   — { revision, library, updatedAt, serverTime, resetAt }, ETag, If-None-Match → 304
PUT /sync/library   — { library, baseRevision, deviceId? } bzw. If-Match → 200 { revision, serverTime } | 409 (aktueller Stand) | 400 | 413 | 428
```

- **Ein Dokument pro Konto** (`services/library-service.ts`) mit Revision wie bei Projekten. Ohne Zeile: Revision 0, leer. Geprüft wird jede Vorlage (`validatePageTemplate`, `sanitizeLibrary` aus core); eine ungültige oder doppelte ID lehnt den ganzen PUT mit `400 {errors}` ab. Höchstens 500 Seitenvorlagen und 200 Buch-Templates, Größe wie `SYNC_DOC_MAX_BYTES`.
- **Client** (`sync/library.ts`, Auslöser in `sync/runtime.ts`): beim Start, 2 s nach jeder Änderung der Bibliothek, bei `online`/`visibilitychange`, alle 60 s und nach Login bzw. Konto-Import. Die Basis (zuletzt synchronisierter Stand mit Revision und Serverzeit) liegt in `localStorage` unter `memoryink:library-sync`, gebunden an API-URL und Nutzer-ID — eine Basis eines anderen Kontos wird nie benutzt.
- **Zusammenführen** (`mergeLibraries` in core) pro Vorlagen-ID gegen die Basis: Änderung auf einer Seite gewinnt; Löschen gilt nur für unveränderte Vorlagen (Löschen gegen Ändern: die Änderung bleibt); beide Seiten verschieden geändert → die Fassung des Servers behält die ID, die eigene wird als Kopie mit neuer ID und dem Namenszusatz „ (dieses Gerät)“ gespeichert (Hinweis auf der Startseite). Die Kopie trägt `conflictOf: <ID der anderen Fassung>` (wird mitsynchronisiert und von `sanitizeLibrary` behalten; der Vorlagen-Editor erhält die Markierung beim Speichern). Aufgelöst wird im Dialog „Eigene Vorlagen …“ des Cloud-Kontos (`resolveLibraryConflict` in core): die gewählte Fassung landet ohne Namenszusatz unter der ursprünglichen ID, die Kopie verschwindet, Verweise von Buch-Templates auf die Kopie zeigen auf die ursprüngliche ID; fehlt die andere Fassung inzwischen, wird die Kopie zur normalen Vorlage. Die Auflösung ist eine gewöhnliche Änderung der Bibliothek und wird beim nächsten Abgleich übertragen. Ohne Basis (erstes Gerät, anderes Konto) werden die Bibliotheken vereinigt. Bei `409` wird erneut zusammengeführt (bis zu 5 Versuche).
- **Cloud-Daten löschen** leert die Bibliothek und erhöht die Revision (ein alter ETag passt nie wieder). Geräte mit einer Basis vor `resetAt` führen ohne Basis zusammen: Sie behalten ihre Vorlagen und laden sie wieder hoch. `memoryink user delete` entfernt die Zeile.
- **Konto-ZIP:** `templates.json` (`format: 'memoryink-template-library'`, Version 1) mit beiden Listen, nur wenn die Bibliothek nicht leer ist. Der **Import** fügt Vorlagen mit neuer ID hinzu; vorhandene IDs bleiben unverändert (Bericht `templates: { pageTemplates, bookTemplates, skipped }`).
- **Daten von `local`:** `adoptLocalData` überträgt auch die Bibliothek (fehlende IDs) an den ersten Nutzer.
- `GET /account` zählt `pageTemplates` und `bookTemplates` im Speicherbereich.

---

## 9. Betrieb

| Variable | Default | Bedeutung |
|----------|---------|-----------|
| `QUOTA_BYTES` | unbegrenzt | Speicher pro Konto für Originale (`K`/`M`/`G`/`T`, Basis 1024); pro Konto `memoryink user quota <name> <Größe\|default\|unlimited>` |
| `GC_INTERVAL_HOURS` | `24` | Aufräumjob im API-Prozess (erster Lauf 10 min nach dem Start), `0` = aus; außerdem `memoryink gc [--dry-run]` |
| `GC_BLOB_GRACE_HOURS` | `72` | Schonfrist für nicht referenzierte Bilder |
| `TOMBSTONE_TTL_DAYS` | `90` | Aufbewahrung gelöschter Projekte |
| `PREVIEW_CACHE_MAX_BYTES` | `2G` | Obergrenze des Vorschau-Caches (`0` = keine) |
| `METRICS_TOKEN` | — | Bearer-Token für `/metrics`; ohne Angabe nur direkt von Loopback (ohne `X-Forwarded-For`/`Forwarded`/`X-Real-IP`) |

**Aufräumjob** (`services/gc.ts`, Bericht in `server_meta` und im Log, Läufe überlappen nie):

1. Tombstones älter als `TOMBSTONE_TTL_DAYS` entfernen (Dokument und Hinweise per `ON DELETE CASCADE`), Hinweise „überschrieben“ älter als 30 Tage.
2. Blob-Zeilen, die kein nicht gelöschtes Projekt des Besitzers referenziert (`json_each` über `$.images`), nach der Schonfrist in einer `IMMEDIATE`-Transaktion löschen. Ein gleichzeitiges `PUT` sieht danach `422 missingBlobs` und lädt neu hoch.
3. Dateien, für die kein Besitzer mehr eine Zeile hat, samt Vorschauen löschen. Upload und Aufräumen sperren denselben Hash (`BlobLocks`, nur im API-Prozess — `memoryink gc` parallel zur API hat ein kleines Fenster).
4. Integrität: Zeilen ohne Datei entfernen (Metrik), verwaiste Dateien und `tmp/*.part` älter als 24 h löschen.
5. Vorschau-Cache: verwaiste Einträge, danach die am längsten nicht genutzten bis unter das Limit (ein Treffer setzt die Änderungszeit neu).
6. Abgelaufene Sitzungen.

**Kontingent:** geprüft vor dem Lesen (`Content-Length`) und nach dem Hashen; Bilder, die das Konto schon hat, zählen nicht, Dokumente und Vorschauen auch nicht. Antwort `507 {error: 'quota_exceeded', usedBytes, quotaBytes}` (bewusst nicht `413`, das Clients als dauerhafte Ablehnung werten). Die Web-App behält den Eintrag in der Outbox und zeigt „Cloud-Speicher voll (x von y belegt)“.

**Monitoring:** `GET /health` (Datenbank, Schreibprobe in Blob- und Vorschau-Verzeichnis, sonst `503`). `GET /metrics` im Prometheus-Format: `memoryink_users{state}`, `memoryink_projects{state}`, `memoryink_blob_rows`, `memoryink_blob_account_bytes`, `memoryink_blob_files`, `memoryink_preview_cache_bytes|files`, `memoryink_exports_running|waiting`, `memoryink_heic_converter_available`, `memoryink_quota_exceeded_total`, `memoryink_gc_last_*`, `memoryink_gc_dangling_rows`, `process_*`.

---

## 10. Konto: Export, Löschen, Import

```
GET    /account             — {user: {name, createdAt}, storage: {usedBytes, quotaBytes|null, blobs, projects}}
GET    /account/export      — ZIP (gestreamt, ZIP64, Originale unkomprimiert)
DELETE /account/data        — {confirm: <Nutzername>} → {projects, blobs, bytes}; setzt data_reset_at
POST   /account/import      — Body application/zip (höchstens IMPORT_MAX_BYTES, Default 20G) → Bericht
```

- **ZIP:** `account.json` (`format: 'memoryink-account-export'`, Version, Speicher, Bilder pro Projekt), `projects/<Name>-<id>/project.json` (Dokument mit Revision) und `…/images/<Dateiname>` (doppelte Namen `-2`, `-3`, Namen für Dateisysteme bereinigt), Bilder ohne Projekt unter `unassigned/`, die Vorlagen-Bibliothek als `templates.json` (Abschnitt 8a).
- **Cloud-Daten löschen:** alle Projekte (mit Tombstones und Exporten) und Blob-Zeilen des Kontos, danach verwaiste Dateien; die Vorlagen-Bibliothek wird geleert; Konto und Token bleiben. `resetAt` in Liste, `404` und `409` zeigt anderen Geräten, dass bewusst gelöscht wurde: Sie schalten den Sync ab und behalten die lokale Kopie. Die Web-App lädt vorher fehlende Originale und fragt bei Lücken ein zweites Mal. `memoryink user delete <name> --yes` entfernt zusätzlich Konto und Sitzungen.
- **Import** (`services/account-import.ts`, CLI `memoryink user import <name> <datei.zip>`, auch für `local`): prüft das Format, hasht in einem ersten Durchgang alle Bilder (Größenlimit auch beim Entpacken), legt fehlende wie einen Upload ab (Typ aus dem Inhalt) und spielt danach die Dokumente ein. Vorhandene Projekte bleiben unverändert, Tombstones des Kontos werden wiederbelebt, die ID eines anderen Kontos ergibt eine neue ID; die exportierte Revision bleibt erhalten. Der Web-Import lehnt bei zu wenig Kontingent vorab mit `507` ab, die CLI importiert trotzdem und meldet es. Ein Import pro Konto gleichzeitig (`409 import_running`).
- **Web:** Konto-Bereich auf der Startseite (`AccountPanel`; bei `none` nur, wenn der Server Daten von `local` hat): Speicherbalken, „Alle Daten herunterladen (ZIP)“, „Cloud-Daten löschen…“, „Aus ZIP wiederherstellen …“ mit Fortschritt, Bericht und „Wieder verbinden“ für lokale Kopien mit derselben ID.

---

## 11. Entscheidungen (18. November 2026)

| # | Thema | Entscheidung |
|---|-------|--------------|
| 1 | Zielbetrieb | **Selbsthosting** (ein Haushalt pro Server); das Datenmodell bleibt mehrbenutzerfähig (`owner_id`). |
| 2 | Anmeldung | **Token- und Proxy-Auth**; ohne `MEMORYINK_AUTH` offen mit implizitem Nutzer `local`. OIDC später. Nutzerverwaltung per CLI, Proxy-Nutzer entstehen automatisch. `POST /export` braucht bei aktiver Anmeldung einen Login. |
| 3 | Opt-in | **Pro Projekt** („In der Cloud sichern“); bestehende Projekte werden nicht ungefragt hochgeladen. |
| 4 | Konflikte | **Automatisch „zuletzt gespeichert gewinnt“ pro Einheit** (das zusammenführende Gerät) plus Hinweis „überschrieben“ mit „Zurückholen“ — auf allen Geräten, 30 Tage, höchstens 50 pro Projekt. Der Undo-Verlauf wird nach dem Zusammenführen geleert. |
| 5 | Bilder | **Unverändertes Original**; GPS fällt nur in Vorschauen weg. |
| 6 | HEIC/HEIF | **Original hochladen, der Server wandelt um** — mit externem Werkzeug (`HEIC_CONVERTER`, `heif-dec` im Docker-Image), weil sharp kein HEVC dekodiert. |
| 7 | Zweitgeräte | **Vorschau, Original bei Bedarf**; „Offline verfügbar halten“ pro Projekt. |
| 8 | Daten von `local` | Gehen beim Einschalten der Anmeldung an den **ersten angelegten Nutzer** — Projekte und Bilder (`adoptLocalData`). |
| 9 | Server-Modell | **`project_documents` (JSON) ist maßgeblich.** Die relationalen Tabellen `pages`/`images` sind entfernt. |
| 10 | Feingranulare `/projects`-Endpunkte | **Entfernt** (die App hat noch keine Nutzer); geblieben ist `POST /projects/:id/export`. |
| 11 | Exporteinstellungen | Gehören zum Projekt (`BookProject.exportSettings`) und werden mitsynchronisiert. |
| 12 | Speicher-Backend | **Lokales Dateisystem** hinter dem `BlobStore`-Interface; S3 kann später dazukommen. |
| 13 | Kontingent, Aufbewahrung | `QUOTA_BYTES` als Default mit Override pro Konto; Tombstones 90 Tage; Bilder gelöschter Projekte nach der Schonfrist frei; Konten werden **nie automatisch** gelöscht. |
| 14 | Teilen/Kollaboration | **Später**, kein Umbau jetzt (`project_members` käme mit einer Migration). |
| – | Tombstone auf anderen Geräten | Ohne lokale Änderungen Kopie entfernen, sonst „Wiederherstellen“ / „Auch hier löschen“. |
| – | Export synchronisierter Projekte | Auf dem Server aus den Blobs, Fallback `POST /export`. |
| – | Konto | ZIP-Export, „Cloud-Daten löschen“ und Import in Web und CLI; beim Import vorhandene Projekte überspringen; Kontingent beim Web-Import ja, in der CLI nein. |
| – | Monitoring | `GET /metrics` (Prometheus) und `GET /health`. |

---

## 12. Tests

- **core:** `merge.test.ts` (alle Einheiten, ohne `base`, `prefer`, Zurückholen).
- **core:** `template-library.test.ts` (Zusammenführen, Kopie bei Konflikt, Bereinigen, Import).
- **API:** `sync-library.test.ts` (Revisionen, `409`/`400`/`413`/`428`, Konten getrennt, Löschen), `auth.test.ts` (Token, Proxy, CSRF, Besitz), `sync.test.ts` (Blobs: Hash, Typ, Größe, Dedupe, Owner-Isolation), `sync-projects.test.ts` (ETag, `409`/`422`/`413`/`428`, Tombstones, Hinweise „überschrieben“), `sync-preview.test.ts` (Vorschau, HEIC mit gefälschtem und — falls vorhanden — echtem Konverter, Export aus Blobs ohne Client-Pfade), `ops.test.ts` (Aufräumjob, Kontingent, Konto, `/health`, `/metrics`), `account-import.test.ts`, `cli.test.ts`, `db/migration.test.ts` (alte Datenbanken, `adoptLocalData`).
- **Web** (vitest + fake-indexeddb): `sync/library.test.ts` (zwei Geräte, Konflikt, `409` während des Hochladens, Reset, Kontowechsel), `sync/engine.test.ts` mit simuliertem Server (Erstkopplung, Pull, Zusammenführen, Vorschauen, Tombstones, `507`, Reset, Hinweise anderer Geräte), `store/local-db.test.ts` (IndexedDB-Migrationen, Outbox), `sync/describe.test.ts`, `api/sync.test.ts`.
- **E2E** (Token-Modus, zwei Browser-Kontexte): `10-auth-token`, `11-cloud-sync` (A sichert, B lädt; gleichzeitige Änderungen; Vorschauen, Server-Export, Offline, Überall löschen), `12-account` (Speicher, ZIP, Cloud-Daten löschen, Import), `18-template-library-sync` (Seitenvorlage mit Farbe/Rand und Buch-Template mit Rückseite auf ein zweites Gerät, Löschen). Der Sync-Test verwendet PNGs, weil das Test-JPEG der Fixtures für sharp nicht lesbar ist.

---

## 13. Offene Punkte

- OIDC-Anmeldung (Entscheidung 2) und ein S3-Backend (Entscheidung 12).
- Originale von Google Photos/immich über deren API holen (heute Vorschau des Proxys bzw. nur in der Import-Sitzung).
- Geräte mit „Original bei Bedarf“ zeigen beim Zoomen die 1024-px-Vorschau; HEIC-Originale zeigen Browser außer Safari auf dem importierenden Gerät nicht an.
- „Löschen vs. Ändern“ einer Seite behält die Seite ohne Hinweis. Ein Gerät, das länger als 30 Tage nicht abgeglichen hat, bekommt ältere Hinweise nicht mehr.
- `memoryink gc` teilt die Sperre pro Hash nicht mit einer laufenden API.
- Der Konto-Import läuft synchron in einer Anfrage (Zeitlimits eines Reverse-Proxys anheben); Projekte mit neuer ID verlieren die Verbindung zu lokalen Kopien mit der alten ID.
