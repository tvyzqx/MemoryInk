#!/usr/bin/env node
/**
 * MemoryInk admin CLI
 *
 *   memoryink user add <name>                       create a user and print the access token once
 *   memoryink user list                             list users with storage and last activity
 *   memoryink user revoke <name>                    revoke token and sessions of a user
 *   memoryink user quota <name> <size|default|unlimited>
 *   memoryink user export <name> <file.zip>         all data of a user as ZIP
 *   memoryink user import <name> <file.zip>         restore such a ZIP into the account
 *   memoryink user delete <name> --yes              delete the user with all data
 *   memoryink gc [--dry-run]                        cleanup job (section 18)
 *   memoryink stats                                 key figures
 *
 * Uses the same database and directories as the API (DATA_DIR, BLOB_DIR, PREVIEW_DIR).
 */
import * as fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { closeDb, db } from './db/schema.js';
import * as users from './services/user-service.js';
import * as account from './services/account-service.js';
import { destroyUserSessions } from './plugins/session.js';
import { FsBlobStore } from './storage/blob-store.js';
import { blobDir, previewDir } from './storage/paths.js';
import { formatSize, parseOpsConfig, parseSize } from './services/ops-config.js';
import { describeGcReport, lastGcReport, previewCacheSize, runGc } from './services/gc.js';
import { describeImportReport, ImportError, importAccountZip } from './services/account-import.js';

const USAGE = `Verwendung:
  memoryink user add <name>          Nutzer anlegen, Token wird einmal ausgegeben
  memoryink user list                Nutzer mit Speicher und letzter Aktivität
  memoryink user revoke <name>       Token und Sitzungen eines Nutzers widerrufen
  memoryink user quota <name> [<Größe|default|unlimited>]
                                     Kontingent zeigen/setzen (z. B. 20G; default = QUOTA_BYTES)
  memoryink user export <name> <datei.zip>
                                     Alle Daten des Nutzers als ZIP (Projekte und Originale)
  memoryink user import <name> <datei.zip>
                                     Konto-Export einspielen (vorhandene Projekte bleiben unverändert;
                                     "local" = Nutzer ohne Anmeldung)
  memoryink user delete <name> --yes Nutzer mit allen Projekten und Bildern löschen
  memoryink gc [--dry-run]           Aufräumen (Bilder ohne Projekt, alte Tombstones, Vorschau-Cache)
  memoryink stats                    Kennzahlen

Datenbank und Speicher: DATA_DIR (Default ./data), BLOB_DIR, PREVIEW_DIR.`;

type Out = (s: string) => void;

function storeDeps() {
  return { blobStore: new FsBlobStore(blobDir()), previewDir: previewDir() };
}

function quotaText(quota: number | null): string {
  return quota === null ? 'unbegrenzt' : formatSize(quota);
}

function requireUser(name: string | undefined, err: Out, usage: string): users.User | null {
  if (!name) {
    err(`Name fehlt: ${usage}`);
    return null;
  }
  const user = users.getUserByName(name);
  if (!user) err(`Kein Nutzer "${name}".`);
  return user;
}

export async function runCli(argv: string[], out: Out = console.log, err: Out = console.error): Promise<number> {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const [group, command, name, ...rest] = argv.filter((a) => !a.startsWith('--'));

  if (group === 'gc') {
    const ops = parseOpsConfig();
    const report = await runGc({
      ...storeDeps(),
      blobGraceMs: ops.blobGraceMs,
      tombstoneTtlMs: ops.tombstoneTtlMs,
      previewCacheMaxBytes: ops.previewCacheMaxBytes,
      dryRun: flags.has('--dry-run'),
      log: err,
    });
    out(describeGcReport(report));
    return 0;
  }

  if (group === 'stats') {
    const ops = parseOpsConfig();
    const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    const blobBytes = count('SELECT COALESCE(SUM(size), 0) AS n FROM blobs');
    const cache = await previewCacheSize(previewDir());
    const gc = lastGcReport();
    out(`Nutzer:            ${count('SELECT COUNT(*) AS n FROM users WHERE revoked_at IS NULL')} aktiv, ${count('SELECT COUNT(*) AS n FROM users WHERE revoked_at IS NOT NULL')} widerrufen`);
    out(`Projekte (Cloud):  ${count('SELECT COUNT(*) AS n FROM projects WHERE revision > 0 AND deleted_at IS NULL')} aktiv, ${count('SELECT COUNT(*) AS n FROM projects WHERE deleted_at IS NOT NULL')} gelöscht (Tombstones)`);
    out(`Originale:         ${count('SELECT COUNT(DISTINCT sha256) AS n FROM blobs')} Dateien, ${formatSize(blobBytes)} über alle Konten`);
    out(`Vorschau-Cache:    ${cache.files} Dateien, ${formatSize(cache.bytes)}${ops.previewCacheMaxBytes > 0 ? ` (Limit ${formatSize(ops.previewCacheMaxBytes)})` : ''}`);
    out(`Kontingent:        ${quotaText(ops.defaultQuotaBytes)} (Default)`);
    out(`Letztes Aufräumen: ${gc ? `${gc.startedAt.replace('T', ' ').slice(0, 16)} UTC, ${formatSize(gc.blobBytes + gc.previewBytes)} frei` : 'noch nie'}`);
    return 0;
  }

  if (group !== 'user' || !command) {
    err(USAGE);
    return group === undefined || group === 'help' || flags.has('--help') ? 0 : 2;
  }

  switch (command) {
    case 'add': {
      if (!name) {
        err('Name fehlt: user add <name>');
        return 2;
      }
      try {
        const { user, token } = users.createUser(name);
        out(`Nutzer "${user.name}" angelegt.`);
        out('');
        out(`  Token: ${token}`);
        out('');
        out('Das Token wird nur jetzt angezeigt. Es dient zur Anmeldung in der Web-App');
        out('(MEMORYINK_AUTH=token) und für Skripte als "Authorization: Bearer <Token>".');
        return 0;
      } catch (e) {
        err(e instanceof Error ? e.message : String(e));
        return 1;
      }
    }
    case 'list': {
      const list = users.listUsers();
      if (list.length === 0) {
        out('Keine Nutzer angelegt.');
        return 0;
      }
      const defaultQuota = parseOpsConfig().defaultQuotaBytes;
      const width = Math.max(4, ...list.map((u) => u.name.length));
      out(`${'Name'.padEnd(width)}  Status      Anmeldung  Angelegt    Speicher               Letzte Aktivität`);
      for (const u of list) {
        const status = u.revokedAt ? 'widerrufen' : 'aktiv';
        const kind = u.hasToken ? 'Token' : u.revokedAt ? '–' : 'Proxy';
        const storage = account.storageInfo(u.id, defaultQuota);
        const used = `${formatSize(storage.usedBytes)} / ${quotaText(storage.quotaBytes)}`;
        const last = account.lastActivity(u.id)?.slice(0, 10) ?? '–';
        out(`${u.name.padEnd(width)}  ${status.padEnd(10)}  ${kind.padEnd(9)}  ${u.createdAt.slice(0, 10)}  ${used.padEnd(21)}  ${last}`);
      }
      return 0;
    }
    case 'revoke': {
      if (!name) {
        err('Name fehlt: user revoke <name>');
        return 2;
      }
      const user = users.getUserByName(name);
      if (!users.revokeUser(name) || !user) {
        err(`Kein aktiver Nutzer "${name}".`);
        return 1;
      }
      const sessions = destroyUserSessions(user.id);
      out(`Nutzer "${name}" widerrufen (${sessions} Sitzung(en) beendet). Die Projekte bleiben erhalten.`);
      return 0;
    }
    case 'quota': {
      const user = requireUser(name, err, 'user quota <name> [<Größe|default|unlimited>]');
      if (!user) return name ? 1 : 2;
      const value = rest[0];
      const defaultQuota = parseOpsConfig().defaultQuotaBytes;
      if (!value) {
        const setting = account.quotaSetting(user.id);
        out(
          `Kontingent von "${user.name}": ${quotaText(account.effectiveQuota(user.id, defaultQuota))}${setting === null ? ' (Default)' : ''}, belegt ${formatSize(account.usedBytes(user.id))}.`,
        );
        return 0;
      }
      let parsed: number | 'default' | 'unlimited';
      if (value === 'default' || value === 'unlimited') parsed = value;
      else {
        const bytes = parseSize(value);
        if (bytes === null || bytes <= 0) {
          err(`Ungültige Größe "${value}" (z. B. 20G, 500M, default, unlimited).`);
          return 2;
        }
        parsed = bytes;
      }
      account.setQuota(user.id, parsed);
      out(`Kontingent von "${user.name}": ${quotaText(account.effectiveQuota(user.id, defaultQuota))}${parsed === 'default' ? ' (Default)' : ''}.`);
      return 0;
    }
    case 'export': {
      const user = requireUser(name, err, 'user export <name> <datei.zip>');
      if (!user) return name ? 1 : 2;
      const file = rest[0];
      if (!file) {
        err('Zieldatei fehlt: user export <name> <datei.zip>');
        return 2;
      }
      if (fs.existsSync(file)) {
        err(`"${file}" existiert bereits.`);
        return 1;
      }
      try {
        await pipeline(
          account.accountZip(user.id, storeDeps().blobStore, parseOpsConfig().defaultQuotaBytes),
          fs.createWriteStream(file, { flags: 'wx' }),
        );
      } catch (e) {
        fs.rmSync(file, { force: true });
        err(`Export fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
      }
      out(`Daten von "${user.name}" exportiert: ${file} (${formatSize(fs.statSync(file).size)}).`);
      return 0;
    }
    case 'import': {
      // The implicit user of MEMORYINK_AUTH=none has no row until its first request
      const user =
        name === users.LOCAL_USER_NAME ? users.ensureLocalUser() : requireUser(name, err, 'user import <name> <datei.zip>');
      if (!user) return name ? 1 : 2;
      const file = rest[0];
      if (!file) {
        err('ZIP-Datei fehlt: user import <name> <datei.zip>');
        return 2;
      }
      if (!fs.existsSync(file)) {
        err(`"${file}" nicht gefunden.`);
        return 1;
      }
      try {
        const report = await importAccountZip(user.id, file, {
          blobStore: storeDeps().blobStore,
          defaultQuotaBytes: parseOpsConfig().defaultQuotaBytes,
          enforceQuota: false,
          maxBlobBytes: Number(process.env.BLOB_MAX_BYTES) || 50 * 1024 * 1024,
          maxDocumentBytes: Number(process.env.SYNC_DOC_MAX_BYTES) || 2 * 1024 * 1024,
        });
        out(`Import für "${user.name}"${report.sourceUser && report.sourceUser !== user.name ? ` (Export von "${report.sourceUser}")` : ''}:`);
        out(describeImportReport(report));
        return 0;
      } catch (e) {
        err(`Import fehlgeschlagen: ${e instanceof ImportError || e instanceof Error ? e.message : String(e)}`);
        return 1;
      }
    }
    case 'delete': {
      const user = requireUser(name, err, 'user delete <name> --yes');
      if (!user) return name ? 1 : 2;
      if (!flags.has('--yes')) {
        const storage = account.storageInfo(user.id, null);
        err(
          `Löscht "${user.name}" mit ${storage.projects} Projekt(en) und ${storage.blobs} Bild(ern) (${formatSize(storage.usedBytes)}) endgültig.\n` +
            `Zur Bestätigung erneut mit --yes aufrufen (vorher ggf. "user export ${user.name} <datei.zip>").`,
        );
        return 1;
      }
      const result = await account.deleteUserCompletely(user.id, storeDeps());
      out(
        `Nutzer "${user.name}" gelöscht: ${result.projects} Projekt(e), ${result.blobs} Bild(er), ${formatSize(result.blobBytes)} Dateien freigegeben.`,
      );
      return 0;
    }
    default:
      err(USAGE);
      return 2;
  }
}

// Run when executed directly (not when imported by the tests)
const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('/cli.js');
if (isMain) {
  const code = await runCli(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  });
  closeDb();
  process.exit(code);
}
