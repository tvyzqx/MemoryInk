# Konzept: Optionale Cloud-Synchronisation

Stand: 18. November 2026 · Status: **Entwurf, nichts davon ist umgesetzt**

Das Web-Frontend speichert Projekte und Originalbilder heute nur lokal in IndexedDB. Die API bietet `/projects`-Endpunkte (SQLite), aber das Frontend nutzt sie nicht. Dieses Dokument beschreibt, wie beides optional zusammenkommen kann, ohne das lokale Arbeiten aufzugeben.

---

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
| Bilder | `POST /projects/:id/upload`: kein Hash, `width/height = 0`, kein EXIF. Kein Endpunkt zum Herunterladen. Dateien liegen unter `/uploads/<nanoid>.<ext>` (seit Etappe 1 nur noch für den Besitzer abrufbar). | Kein Dedupe und kein Abgleich „fehlt schon?“. Ein zweites Gerät kommt nicht an die Bilder. |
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

Die Zusammenführung ist eine reine Funktion `merge3(base, local, remote) → {merged, conflicts}` in `@memoryink/core` und lässt sich vollständig per Unit-Test prüfen.

### Löschen

- Lokal löschen bei aktivem Sync: Rückfrage „Nur auf diesem Gerät“ oder „Überall (auch Cloud)“.
- Der Server führt Tombstones 30 Tage. Ein anderes Gerät mit lokalen Änderungen am gelöschten Projekt fragt nach („Wiederherstellen?“).

---

## 7. Bilder-Upload im Detail

- **Was wird hochgeladen?** Standard ist das unveränderte Original (nötig für 300-dpi-Druck und den serverseitigen Export). Optional gibt es den Modus „Speicher sparen“, der auf die maximal nötige Druckauflösung verkleinert (längste Kante z. B. 6000 px, JPEG q 92).
- **HEIC/HEIF** (iPhone): Die Importe aus iCloud und Dropbox lassen HEIC heute zu, eine Konvertierung im Frontend gibt es nicht, und außer Safari zeigen Browser HEIC nicht an. Entscheidung offen: im Browser konvertieren oder als Original hochladen und serverseitig mit sharp/libheif konvertieren.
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

### Noch offen

3 (Opt-in pro Projekt oder global), 4 (Konfliktverhalten), 5 (Originale oder verkleinert, GPS), 6 (HEIC), 7 (lokale Kopien auf Zweitgeräten), 9 (Server-Modell: Dokument oder relationale Tabellen maßgeblich), 10 (Zukunft der feingranularen Endpunkte), 12 (Speicher-Backend), 13 (Kontingent und Aufbewahrung), 14 (Teilen und Kollaboration). Die Vorschläge stehen jeweils in den Abschnitten oben.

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
3. **Dokument-Sync ohne Konflikte:** `GET/PUT /sync/projects/:id` mit Revision. Push/Pull nur als Fast-Forward, bei 409 vorerst „Kopie anlegen“.
4. **`merge3` in core** mit umfangreichen Unit-Tests, dann im Sync-Worker verwenden. Dazu Konflikt-Hinweis in der UI.
5. **Zweites Gerät:** Liste „In der Cloud“, Lazy-Load der Bilder, Vorschau-Route.
6. **Betrieb:** Kontingente, Konto löschen/exportieren, Aufräumjob für Blobs, Monitoring.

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
- Noch offen für spätere Etappen: Google-Photos-Tokens liegen weiterhin global auf dem Server (nicht pro Nutzer). Upload-Rate-Limits fehlen noch.
