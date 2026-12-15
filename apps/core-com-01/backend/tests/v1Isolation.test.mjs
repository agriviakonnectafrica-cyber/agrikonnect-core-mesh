/**
 * Isolation vis-à-vis de V1 — garde STATIQUE (sans base).
 *
 * Exigence : AUCUNE dépendance SQL directe aux tables V1 ; l'identité n'est
 * consommée que comme IdentityContext abstrait (charte § 1.2, § 7.2, § 8.3).
 *  - le schéma Prisma ne déclare que des tables de communication ;
 *  - le code `src/` n'utilise aucun délégué Prisma hors de ce schéma ;
 *  - le SQL brut ne vise que des tables de communication ;
 *  - aucune migration ne crée ni ne modifie une table V1.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const schema = readFileSync(path.join(RACINE, 'prisma', 'schema.prisma'), 'utf8').replace(/\r\n/g, '\n');

/** Tables de communication autorisées (préfixe `comm_` ou table historique du module). */
const TABLES_COMMUNICATION = new Set([
  'conversations', 'messages', 'user_blocks',
  'call_sessions', 'call_participants', 'call_events',
  'push_devices', 'notifications', 'notification_preferences',
  'sms_messages', 'sms_consents', 'sms_batch_logs',
  'idempotency_keys', 'rate_limit_hits',
  'comm_profiles', 'comm_statuses', 'comm_status_views',
  'comm_directory_users', 'comm_directory_organizations', 'comm_directory_memberships',
  'comm_outbox_events', 'comm_audit_events', 'comm_audit_obs_relay',
]);

/** Tables V1 qu'aucun fichier de ce service ne doit viser. */
const TABLES_V1 = ['profiles', 'memberships', 'organizations', 'domain_events', 'audit_logs', 'settings', 'farms', 'plots', 'crops', 'productions', 'cooperatives', 'invitations'];

const fichiers = (dossier, extension) => readdirSync(dossier).flatMap((nom) => {
  const chemin = path.join(dossier, nom);
  if (statSync(chemin).isDirectory()) return fichiers(chemin, extension);
  return chemin.endsWith(extension) ? [chemin] : [];
});

const modeles = [...schema.matchAll(/^model (\w+) \{([\s\S]*?)\n\}/gm)].map(([, nom, corps]) => ({
  nom,
  delegue: nom[0].toLowerCase() + nom.slice(1),
  table: corps.match(/@@map\("([^"]+)"\)/)?.[1] ?? null,
}));

test('Schéma Prisma : uniquement des tables de communication, chacune mappée explicitement', () => {
  assert.ok(modeles.length >= 20, 'schéma lu');
  for (const m of modeles) {
    assert.ok(m.table, `${m.nom} : @@map obligatoire (nom de table explicite)`);
    assert.ok(TABLES_COMMUNICATION.has(m.table), `${m.nom} → ${m.table} : table hors du périmètre communication`);
  }
  for (const v1 of ['Profile', 'Membership', 'Organization', 'DomainEvent', 'AuditLog', 'Setting']) {
    assert.doesNotMatch(schema, new RegExp(`^model ${v1} \\{`, 'm'), `modèle V1 ${v1} absent`);
    assert.doesNotMatch(schema, new RegExp(`\\s${v1}(\\[\\])?\\??\\s+@relation`), `aucune relation vers ${v1}`);
  }
});

test('Code src/ : aucun délégué Prisma hors du schéma de communication', () => {
  const delegues = new Set(modeles.map((m) => m.delegue));
  const utilises = new Map();
  for (const fichier of fichiers(path.join(RACINE, 'src'), '.js')) {
    const source = readFileSync(fichier, 'utf8');
    for (const [, delegue] of source.matchAll(/\b(?:prisma|db|tx|client)\.([a-z][A-Za-z]+)\.(?:find|create|update|upsert|delete|count|aggregate|groupBy)/g)) {
      if (!utilises.has(delegue)) utilises.set(delegue, path.relative(RACINE, fichier));
    }
  }
  assert.ok(utilises.size >= 15, 'délégués détectés');
  for (const [delegue, fichier] of utilises) {
    assert.ok(delegues.has(delegue), `${fichier} : délégué « ${delegue} » absent du schéma de communication`);
  }
});

test('SQL brut et migrations : aucune table V1 visée', () => {
  const motifV1 = new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\\s+(?:"?public"?\\.)?"?(${TABLES_V1.join('|')})"?\\b`, 'i');
  for (const fichier of fichiers(path.join(RACINE, 'src'), '.js')) {
    const source = readFileSync(fichier, 'utf8');
    for (const [requete] of source.matchAll(/\$(?:queryRaw|executeRaw)(?:Unsafe)?`[^`]*`/g)) {
      assert.doesNotMatch(requete, motifV1, `${path.relative(RACINE, fichier)} : SQL brut vers une table V1`);
    }
  }
  const migrations = fichiers(path.join(RACINE, 'prisma', 'migrations'), '.sql');
  assert.ok(migrations.length >= 3, 'chaîne de migrations de communication présente');
  for (const fichier of migrations) {
    const sql = readFileSync(fichier, 'utf8').replace(/--.*$/gm, '');
    assert.doesNotMatch(sql, motifV1, `${path.relative(RACINE, fichier)} : migration touchant une table V1`);
    assert.doesNotMatch(sql, /REFERENCES\s+"?(profiles|memberships|organizations)"?/i, `${path.relative(RACINE, fichier)} : clé étrangère vers V1`);
  }
});
