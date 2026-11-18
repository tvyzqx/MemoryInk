#!/usr/bin/env node
/**
 * MemoryInk admin CLI
 *
 *   node packages/api/dist/cli.js user add <name>     create a user and print the access token once
 *   node packages/api/dist/cli.js user list           list users
 *   node packages/api/dist/cli.js user revoke <name>  revoke token and sessions of a user
 *
 * Uses the same database as the API (DATA_DIR, default ./data).
 */
import { closeDb } from './db/schema.js';
import * as users from './services/user-service.js';
import { destroyUserSessions } from './plugins/session.js';

const USAGE = `Verwendung:
  memoryink user add <name>      Nutzer anlegen, Token wird einmal ausgegeben
  memoryink user list            Nutzer auflisten
  memoryink user revoke <name>   Token und Sitzungen eines Nutzers widerrufen

Die Datenbank liegt in DATA_DIR (Default ./data).`;

export function runCli(argv: string[], out: (s: string) => void = console.log, err: (s: string) => void = console.error): number {
  const [group, command, name] = argv;
  if (group !== 'user' || !command) {
    err(USAGE);
    return group === undefined || group === 'help' || group === '--help' ? 0 : 2;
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
      const width = Math.max(4, ...list.map((u) => u.name.length));
      out(`${'Name'.padEnd(width)}  Status      Anmeldung  Angelegt`);
      for (const u of list) {
        const status = u.revokedAt ? 'widerrufen' : 'aktiv';
        const kind = u.hasToken ? 'Token' : u.revokedAt ? '–' : 'Proxy';
        out(`${u.name.padEnd(width)}  ${status.padEnd(10)}  ${kind.padEnd(9)}  ${u.createdAt.slice(0, 10)}`);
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
    default:
      err(USAGE);
      return 2;
  }
}

// Run when executed directly (not when imported by the tests)
const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('/cli.js');
if (isMain) {
  const code = runCli(process.argv.slice(2));
  closeDb();
  process.exit(code);
}
