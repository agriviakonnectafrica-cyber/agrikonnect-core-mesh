// =============================================================================
// Preuve dynamique du DDL de l'addendum CORE-ERD-001-ADD-COM-01 (PROPOSED).
//
// Joue les migrations Flyway V001..V003 du schéma core_communication sur une
// base PostgreSQL JETABLE (PGlite : le moteur PostgreSQL compilé en
// WebAssembly, en mémoire, détruit en fin de script), puis vérifie chaque
// invariant par des écritures qui DOIVENT passer et d'autres qui DOIVENT être
// refusées par la base. Aucune base partagée n'est touchée, aucun secret n'est lu.
//
// Usage : npm ci && npm run prove:ddl   (depuis ce dossier tools/)
// Sortie : ../evidence/ddl-proof.json, code de sortie 1 au moindre échec.
// =============================================================================
import { PGlite } from '@electric-sql/pglite';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ICI = dirname(fileURLToPath(import.meta.url));
const RACINE = join(ICI, '..');
const DOSSIER_MIGRATIONS = join(RACINE, 'CORE-ERD-001-ADD-COM-01', 'migrations', 'core-com');
const SCHEMA = 'core_communication';

// Les 22 tables attendues, par domaine propriétaire (carte AGK-COMM-MAP-001).
const TABLES_ATTENDUES = [
  'conversations', 'messages', 'user_blocks',
  'call_sessions', 'call_participants', 'call_events',
  'push_devices', 'notifications', 'notification_preferences',
  'sms_messages', 'sms_consents', 'sms_batch_logs',
  'idempotency_keys', 'rate_limit_hits',
  'comm_profiles', 'comm_statuses', 'comm_status_views',
  'comm_directory_users', 'comm_directory_organizations', 'comm_directory_memberships',
  'comm_outbox_events', 'comm_audit_events',
].sort();

// Tables V1 qui ne doivent JAMAIS apparaître dans le schéma de communication.
const TABLES_V1_INTERDITES = ['profiles', 'memberships', 'organizations', 'domain_events', 'audit_logs', 'settings'];

const controles = [];
/** Enregistre un contrôle PASS/FAIL avec son détail lisible. */
const controler = (id, libelle, ok, details = '') => {
  controles.push({ id, controle: libelle, resultat: ok ? 'PASS' : 'FAIL', details: String(details) });
};

/** UUIDv7 conforme RFC 9562 (horodatage 48 bits + aléa), comme côté application. */
const uuidv7 = () => {
  const octets = randomBytes(16);
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i += 1) octets[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  octets[6] = (octets[6] & 0x0f) | 0x70;
  octets[8] = (octets[8] & 0x3f) | 0x80;
  const h = octets.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

const sha256 = (texte) => createHash('sha256').update(texte).digest('hex');

const db = new PGlite();

/** Exécute une écriture qui DOIT réussir ; renvoie l'erreur éventuelle. */
const doitPasser = async (sql, params = []) => {
  try { await db.query(sql, params); return null; } catch (e) { return e; }
};

/** Exécute une écriture qui DOIT échouer ; renvoie le code SQLSTATE obtenu (ou null si acceptée). */
const doitEchouer = async (sql, params = []) => {
  try { await db.query(sql, params); return null; } catch (e) { return e.code ?? 'ERREUR'; }
};

// --- 1. Préparation : rôles NOLOGIN et schéma, comme le DBA et Flyway ---------
await db.exec(`
  CREATE ROLE core_int_01_owner NOLOGIN;
  CREATE ROLE core_int_01_migrator NOLOGIN;
  CREATE ROLE core_int_01_runtime NOLOGIN;
  CREATE ROLE core_int_01_readonly NOLOGIN;
  CREATE SCHEMA ${SCHEMA};
`);

// --- 2. Application des migrations dans l'ordre Flyway ------------------------
const fichiers = readdirSync(DOSSIER_MIGRATIONS).filter((f) => /^V\d{3}__[a-z0-9_]+\.sql$/.test(f)).sort();
controler('DDL-FLYWAY-001', 'Trois migrations Flyway nommées V00N__expand_*', fichiers.length === 3 && fichiers.every((f) => f.includes('__expand_')), fichiers.join(', '));
const journal = [];
for (const fichier of fichiers) {
  const sql = readFileSync(join(DOSSIER_MIGRATIONS, fichier), 'utf8');
  // Expand pur : aucune instruction destructive dans le texte (hors commentaires).
  const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  const destructif = /\b(DROP\s+(TABLE|SCHEMA|COLUMN|INDEX|CONSTRAINT|TYPE)|TRUNCATE|ALTER\s+TABLE\s+\S+\s+DROP)\b/i.test(code);
  controler(`DDL-EXPAND-${fichier}`, `${fichier} : aucune instruction destructive`, !destructif);
  // Un fichier de migration contient plusieurs instructions : exec (protocole simple).
  const erreur = await db.exec(sql).then(() => null, (e) => e);
  controler(`DDL-APPLY-${fichier}`, `${fichier} : appliquée sans erreur sur PostgreSQL`, erreur === null, erreur?.message ?? 'OK');
  journal.push({ version: fichier.slice(1, 4), script: fichier, checksumSha256: sha256(sql), success: erreur === null });
}

// --- 3. Structure : 22 tables, aucune table V1, aucune FK hors schéma ---------
const tables = (await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE' ORDER BY 1`, [SCHEMA])).rows.map((r) => r.table_name);
controler('DDL-STR-001', '22 tables de communication exactement', JSON.stringify(tables) === JSON.stringify(TABLES_ATTENDUES), `${tables.length} : ${tables.join(', ')}`);
controler('DDL-STR-002', 'Aucune table V1 dans le schéma', !tables.some((t) => TABLES_V1_INTERDITES.includes(t)), TABLES_V1_INTERDITES.join(', '));

const fkExternes = (await db.query(`
  SELECT c.conname, nr.nspname AS cible
  FROM pg_constraint c
  JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace
  JOIN pg_class fr ON fr.oid = c.confrelid JOIN pg_namespace nr ON nr.oid = fr.relnamespace
  WHERE c.contype = 'f' AND n.nspname = $1 AND nr.nspname <> $1`, [SCHEMA])).rows;
controler('DDL-ISO-001', 'Zéro clé étrangère hors du schéma core_communication', fkExternes.length === 0, JSON.stringify(fkExternes));

const sansPk = (await db.query(`
  SELECT t.table_name FROM information_schema.tables t
  WHERE t.table_schema = $1 AND t.table_type = 'BASE TABLE'
    AND NOT EXISTS (SELECT 1 FROM information_schema.table_constraints k WHERE k.table_schema = t.table_schema AND k.table_name = t.table_name AND k.constraint_type = 'PRIMARY KEY')`, [SCHEMA])).rows;
controler('DDL-STR-003', 'Chaque table a une clé primaire', sansPk.length === 0, JSON.stringify(sansPk));

const nomsContraintes = (await db.query(`
  SELECT c.conname, c.contype FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
  WHERE n.nspname = $1 AND c.contype IN ('p','u','f','c')`, [SCHEMA])).rows;
const prefixes = { p: 'pk_', u: 'uq_', f: 'fk_', c: 'ck_' };
const malNommees = nomsContraintes.filter((c) => !c.conname.startsWith(prefixes[c.contype]));
controler('DDL-NAME-001', 'Contraintes nommées pk_/uq_/fk_/ck_ (D02)', malNommees.length === 0, `${nomsContraintes.length} contraintes ; écarts : ${JSON.stringify(malNommees)}`);

const sansDefautId = (await db.query(`
  SELECT table_name FROM information_schema.columns
  WHERE table_schema = $1 AND column_name = 'id' AND data_type = 'uuid' AND column_default IS NOT NULL`, [SCHEMA])).rows;
controler('DDL-ID-001', 'Identifiants uuid sans DEFAULT (UUIDv7 côté application, D01)', sansDefautId.length === 0, JSON.stringify(sansDefautId));

const horodatagesSansFuseau = (await db.query(`
  SELECT table_name, column_name FROM information_schema.columns
  WHERE table_schema = $1 AND data_type = 'timestamp without time zone'`, [SCHEMA])).rows;
controler('DDL-TIME-001', 'Tous les instants en timestamptz (D03)', horodatagesSansFuseau.length === 0, JSON.stringify(horodatagesSansFuseau));

// --- 4. Invariants métier portés par la base ----------------------------------
const maintenant = new Date('2026-12-10T10:00:00Z');
const plus = (h) => new Date(maintenant.getTime() + h * 3600 * 1000).toISOString();
const iso = maintenant.toISOString();
const utilisateurA = uuidv7();
const utilisateurB = uuidv7();
const S = SCHEMA;

// 4.1 Statut : expiration exactement 24 h.
const statutOk = await doitPasser(`INSERT INTO ${S}.comm_statuses (id,user_id,organization_id,kind,text,created_at,expires_at) VALUES ($1,$2,'org-1','TEXT','Bonjour',$3,$4)`, [uuidv7(), utilisateurA, iso, plus(24)]);
controler('INV-STATUS-001', 'Statut à created_at + 24 h accepté', statutOk === null, statutOk?.message ?? 'OK');
const statut23h = await doitEchouer(`INSERT INTO ${S}.comm_statuses (id,user_id,kind,text,created_at,expires_at) VALUES ($1,$2,'TEXT','x',$3,$4)`, [uuidv7(), utilisateurA, iso, plus(23)]);
controler('INV-STATUS-002', 'Statut à 23 h refusé (CHECK 24 h)', statut23h === '23514', statut23h);
const statut48h = await doitEchouer(`INSERT INTO ${S}.comm_statuses (id,user_id,kind,text,created_at,expires_at) VALUES ($1,$2,'TEXT','x',$3,$4)`, [uuidv7(), utilisateurA, iso, plus(48)]);
controler('INV-STATUS-003', 'Statut à 48 h refusé (CHECK 24 h)', statut48h === '23514', statut48h);
const statutVideo = await doitEchouer(`INSERT INTO ${S}.comm_statuses (id,user_id,kind,media_key,media_mime_type,created_at,expires_at) VALUES ($1,$2,'IMAGE','k/1','video/mp4',$3,$4)`, [uuidv7(), utilisateurA, iso, plus(24)]);
controler('INV-STATUS-004', 'Média vidéo refusé dans un statut', statutVideo === '23514', statutVideo);
const audioTropLong = await doitEchouer(`INSERT INTO ${S}.comm_statuses (id,user_id,kind,media_key,media_mime_type,duration_ms,created_at,expires_at) VALUES ($1,$2,'AUDIO','k/2','audio/ogg',60001,$3,$4)`, [uuidv7(), utilisateurA, iso, plus(24)]);
controler('INV-STATUS-005', 'Note vocale > 60 s refusée', audioTropLong === '23514', audioTropLong);
const texteVide = await doitEchouer(`INSERT INTO ${S}.comm_statuses (id,user_id,kind,created_at,expires_at) VALUES ($1,$2,'TEXT',$3,$4)`, [uuidv7(), utilisateurA, iso, plus(24)]);
controler('INV-STATUS-006', 'Statut texte sans texte refusé', texteVide === '23514', texteVide);

// 4.2 Rejeu offline d'un statut : même (auteur, localTempId) = un seul statut.
const ltStatut = 'st_' + 'a'.repeat(22);
await db.query(`INSERT INTO ${S}.comm_statuses (id,user_id,kind,text,local_temp_id,created_at,expires_at) VALUES ($1,$2,'TEXT','hors ligne',$3,$4,$5)`, [uuidv7(), utilisateurA, ltStatut, iso, plus(24)]);
const rejeuStatut = await doitEchouer(`INSERT INTO ${S}.comm_statuses (id,user_id,kind,text,local_temp_id,created_at,expires_at) VALUES ($1,$2,'TEXT','hors ligne',$3,$4,$5)`, [uuidv7(), utilisateurA, ltStatut, iso, plus(24)]);
controler('INV-OFFLINE-001', 'Statut rejoué avec le même localTempId refusé (unicité)', rejeuStatut === '23505', rejeuStatut);

// 4.3 Messagerie : sujet métier unique, rejeu localTempId, taille du message.
const conv = uuidv7();
await db.query(`INSERT INTO ${S}.conversations (id,subject_type,subject_id,participant_org_ids,created_at,updated_at) VALUES ($1,'V2.ORDER','CMD-42',ARRAY['org-1','org-2'],$2,$2)`, [conv, iso]);
const sujetDouble = await doitEchouer(`INSERT INTO ${S}.conversations (id,subject_type,subject_id,created_at,updated_at) VALUES ($1,'V2.ORDER','CMD-42',$2,$2)`, [uuidv7(), iso]);
controler('INV-MSG-001', 'Un sujet métier V<n>.* n’ouvre qu’une conversation', sujetDouble === '23505', sujetDouble);
const sujetInvalide = await doitEchouer(`INSERT INTO ${S}.conversations (id,subject_type,subject_id,created_at,updated_at) VALUES ($1,'V11.ORDER','x',$2,$2)`, [uuidv7(), iso]);
controler('INV-MSG-002', 'Préfixe de version hors V1..V10 refusé', sujetInvalide === '23514', sujetInvalide);
const directOk = await doitPasser(`INSERT INTO ${S}.conversations (id,subject_type,subject_id,initiator_user_id,target_user_id,created_at,updated_at) VALUES ($1,'DIRECT','DM:a:b',$2,$3,$4,$4)`, [uuidv7(), utilisateurA, utilisateurB, iso]);
controler('INV-MSG-003', 'Discussion directe entre indépendants (sans organisation) acceptée', directOk === null, directOk?.message ?? 'OK');
const ltMessage = 'msg_' + 'b'.repeat(22);
await db.query(`INSERT INTO ${S}.messages (id,conversation_id,sender_user_id,body,local_temp_id,created_at) VALUES ($1,$2,$3,'Salut',$4,$5)`, [uuidv7(), conv, utilisateurA, ltMessage, iso]);
const rejeuMessage = await doitEchouer(`INSERT INTO ${S}.messages (id,conversation_id,sender_user_id,body,local_temp_id,created_at) VALUES ($1,$2,$3,'Salut',$4,$5)`, [uuidv7(), conv, utilisateurA, ltMessage, iso]);
controler('INV-OFFLINE-002', 'Message rejoué avec le même localTempId refusé (unicité)', rejeuMessage === '23505', rejeuMessage);
const messageTropLong = await doitEchouer(`INSERT INTO ${S}.messages (id,conversation_id,sender_user_id,body,created_at) VALUES ($1,$2,$3,$4,$5)`, [uuidv7(), conv, utilisateurA, 'x'.repeat(3001), iso]);
controler('INV-MSG-004', 'Message > 3000 caractères refusé', messageTropLong === '23514', messageTropLong);
const blocageSoi = await doitEchouer(`INSERT INTO ${S}.user_blocks (id,blocker_id,blocked_id,created_at) VALUES ($1,$2,$2,$3)`, [uuidv7(), utilisateurA, iso]);
controler('INV-MSG-005', 'Se bloquer soi-même refusé', blocageSoi === '23514', blocageSoi);

// 4.4 Appels : audio seul.
const appelAudio = await doitPasser(`INSERT INTO ${S}.call_sessions (id,conversation_id,kind,room_name,created_by,ring_expires_at,created_at,updated_at) VALUES ($1,$2,'DIRECT',$3,$4,$5,$6,$6)`, [uuidv7(), conv, 'room-' + uuidv7(), utilisateurA, plus(0.01), iso]);
controler('INV-CALL-001', 'Appel AUDIO accepté', appelAudio === null, appelAudio?.message ?? 'OK');
const appelVideo = await doitEchouer(`INSERT INTO ${S}.call_sessions (id,conversation_id,kind,media,room_name,created_by,ring_expires_at,created_at,updated_at) VALUES ($1,$2,'DIRECT','VIDEO',$3,$4,$5,$6,$6)`, [uuidv7(), conv, 'room-' + uuidv7(), utilisateurA, plus(0.01), iso]);
controler('INV-CALL-002', 'Appel VIDEO refusé par la base', appelVideo === '23514', appelVideo);

// 4.5 SMS : numéro E.164, consentement cohérent.
const smsMauvaisNumero = await doitEchouer(`INSERT INTO ${S}.sms_messages (id,organization_id,phone,body,sender_id,created_at,updated_at) VALUES ($1,'org-1','0812345678','Alerte','AGRIK',$2,$2)`, [uuidv7(), iso]);
controler('INV-SMS-001', 'Numéro non E.164 refusé', smsMauvaisNumero === '23514', smsMauvaisNumero);
const retraitSansDate = await doitEchouer(`INSERT INTO ${S}.sms_consents (id,organization_id,user_id,purpose,status,granted_at,created_at,updated_at) VALUES ($1,'org-1',$2,'ALERT','WITHDRAWN',$3,$3,$3)`, [uuidv7(), utilisateurA, iso]);
controler('INV-SMS-002', 'Consentement retiré sans date de retrait refusé', retraitSansDate === '23514', retraitSansDate);

// 4.6 Push : empreinte SHA-256 du jeton obligatoire et unique par fournisseur.
const jeton = 'f'.repeat(152);
await db.query(`INSERT INTO ${S}.push_devices (id,user_id,provider,token,token_sha256,installation_id,last_seen_at,created_at,updated_at) VALUES ($1,$2,'FCM',$3,$4,'install-0001',$5,$5,$5)`, [uuidv7(), utilisateurA, jeton, sha256(jeton), iso]);
const jetonDouble = await doitEchouer(`INSERT INTO ${S}.push_devices (id,user_id,provider,token,token_sha256,installation_id,last_seen_at,created_at,updated_at) VALUES ($1,$2,'FCM',$3,$4,'install-0002',$5,$5,$5)`, [uuidv7(), utilisateurB, jeton, sha256(jeton), iso]);
controler('INV-PUSH-001', 'Même jeton FCM enregistré deux fois refusé', jetonDouble === '23505', jetonDouble);

// 4.7 Outbox : enveloppe canonique, aucune donnée personnelle, pas de tenantId.
const enveloppe = (type, payload, extra = {}) => {
  const id = uuidv7();
  return { id, env: { eventId: id, eventType: type, eventVersion: 1, schemaVersion: '1.0.0', payload, ...extra } };
};
const insererOutbox = (e, type) => db.query(
  `INSERT INTO ${S}.comm_outbox_events (id,event_type,event_version,schema_version,aggregate_type,aggregate_id,partition_key,idempotency_key,correlation_id,envelope,occurred_at,created_at) VALUES ($1,$2,1,'1.0.0','message','m1','c1',$3,$4,$5,$6,$6)`,
  [e.id, type, `${e.id}:SENT`, uuidv7(), JSON.stringify(e.env), iso],
);
const bon = enveloppe('comm.message.sent.v1', { conversationId: conv, messageId: uuidv7(), attachmentCount: 0 });
const outboxOk = await insererOutbox(bon, 'comm.message.sent.v1').then(() => null, (e) => e);
controler('INV-OUTBOX-001', 'Événement sans donnée personnelle accepté', outboxOk === null, outboxOk?.message ?? 'OK');
const avecTelephone = enveloppe('comm.message.sent.v1', { conversationId: conv, phone: '+243810000000' });
const refusTel = await insererOutbox(avecTelephone, 'comm.message.sent.v1').then(() => null, (e) => e.code);
controler('INV-OUTBOX-002', 'Événement portant un téléphone refusé', refusTel === '23514', refusTel);
const avecTexte = enveloppe('comm.message.sent.v1', { conversationId: conv, body: 'secret métier' });
const refusTexte = await insererOutbox(avecTexte, 'comm.message.sent.v1').then(() => null, (e) => e.code);
controler('INV-OUTBOX-003', 'Événement portant le texte du message refusé', refusTexte === '23514', refusTexte);
const avecTenant = enveloppe('comm.message.sent.v1', { conversationId: conv }, { tenantId: 'org-1' });
const refusTenant = await insererOutbox(avecTenant, 'comm.message.sent.v1').then(() => null, (e) => e.code);
controler('INV-OUTBOX-004', 'Enveloppe avec tenantId refusée', refusTenant === '23514', refusTenant);
const horsDomaine = enveloppe('identity.user.created.v1', { x: 1 });
const refusDomaine = await insererOutbox(horsDomaine, 'identity.user.created.v1').then(() => null, (e) => e.code);
controler('INV-OUTBOX-005', 'Type hors domaine comm.* refusé', refusDomaine === '23514', refusDomaine);
const ordre = (await db.query(`SELECT sequence FROM ${S}.comm_outbox_events WHERE relayed_at IS NULL ORDER BY sequence`)).rows;
controler('INV-OUTBOX-006', 'Séquence monotone attribuée par la base', ordre.length === 1 && Number(ordre[0].sequence) >= 1, JSON.stringify(ordre));

// 4.8 Audit append-only : seul obs_relayed_at peut être posé, une fois.
const audit = uuidv7();
await db.query(`INSERT INTO ${S}.comm_audit_events (id,actor_id,action,resource,resource_id,integrity_hmac,key_version,created_at) VALUES ($1,$2,'message.sent','messages','m1',$3,1,$4)`, [audit, utilisateurA, sha256('ligne canonique'), iso]);
const auditModif = await doitEchouer(`UPDATE ${S}.comm_audit_events SET action = 'falsifie' WHERE id = $1`, [audit]);
controler('INV-AUDIT-001', 'Modification d’une ligne d’audit refusée', auditModif === '42501', auditModif);
const auditRelais = await doitPasser(`UPDATE ${S}.comm_audit_events SET obs_relayed_at = $2 WHERE id = $1`, [audit, plus(0.001)]);
controler('INV-AUDIT-002', 'Confirmation d’émission vers CORE-OBS-01 admise', auditRelais === null, auditRelais?.message ?? 'OK');
const auditRelais2 = await doitEchouer(`UPDATE ${S}.comm_audit_events SET obs_relayed_at = $2 WHERE id = $1`, [audit, plus(0.002)]);
controler('INV-AUDIT-003', 'Seconde confirmation refusée (figée)', auditRelais2 === '42501', auditRelais2);
const auditSuppr = await doitEchouer(`DELETE FROM ${S}.comm_audit_events WHERE id = $1`, [audit]);
controler('INV-AUDIT-004', 'Suppression d’une ligne d’audit refusée', auditSuppr === '42501', auditSuppr);

// 4.9 Purge planifiée : supprimer un statut expiré emporte ses vues.
const expire = uuidv7();
const ilYa25h = new Date(maintenant.getTime() - 25 * 3600 * 1000).toISOString();
const ilYa1h = new Date(maintenant.getTime() - 1 * 3600 * 1000).toISOString();
await db.query(`INSERT INTO ${S}.comm_statuses (id,user_id,kind,text,created_at,expires_at) VALUES ($1,$2,'TEXT','vieux',$3,$4)`, [expire, utilisateurA, ilYa25h, ilYa1h]);
await db.query(`INSERT INTO ${S}.comm_status_views (status_id,viewer_id,viewed_at) VALUES ($1,$2,$3)`, [expire, utilisateurB, ilYa25h]);
const vueDouble = await doitEchouer(`INSERT INTO ${S}.comm_status_views (status_id,viewer_id,viewed_at) VALUES ($1,$2,$3)`, [expire, utilisateurB, iso]);
controler('INV-STATUS-007', 'Vue enregistrée deux fois refusée (vues idempotentes)', vueDouble === '23505', vueDouble);
const purge = await db.query(`DELETE FROM ${S}.comm_statuses WHERE expires_at <= $1 RETURNING id`, [iso]);
const vuesRestantes = (await db.query(`SELECT count(*)::int AS n FROM ${S}.comm_status_views WHERE status_id = $1`, [expire])).rows[0].n;
controler('INV-STATUS-008', 'Purge des expirés : statut et vues supprimés', purge.rows.length === 1 && vuesRestantes === 0, `purgés=${purge.rows.length} vues=${vuesRestantes}`);

// --- 5. Privilèges : le runtime ne peut pas effacer l'audit ni l'Outbox -------
const sousRole = async (role, sql, params = []) => {
  await db.exec(`SET ROLE ${role}`);
  try { await db.query(sql, params); return null; } catch (e) { return e.code ?? 'ERREUR'; } finally { await db.exec('RESET ROLE'); }
};
const lectureRuntime = await sousRole('core_int_01_runtime', `SELECT count(*) FROM ${S}.conversations`);
controler('PRIV-001', 'Runtime : lecture des conversations autorisée', lectureRuntime === null, lectureRuntime);
const suppressionOutbox = await sousRole('core_int_01_runtime', `DELETE FROM ${S}.comm_outbox_events`);
controler('PRIV-002', 'Runtime : DELETE sur l’Outbox refusé', suppressionOutbox === '42501', suppressionOutbox);
const suppressionMessages = await sousRole('core_int_01_runtime', `DELETE FROM ${S}.messages`);
controler('PRIV-003', 'Runtime : DELETE sur les messages refusé', suppressionMessages === '42501', suppressionMessages);
const ecritureReadonly = await sousRole('core_int_01_readonly', `INSERT INTO ${S}.rate_limit_hits (key,hits,reset_at) VALUES ('k',1,now())`);
controler('PRIV-004', 'Readonly : écriture refusée', ecritureReadonly === '42501', ecritureReadonly);
const publicSchema = (await db.query(`SELECT has_schema_privilege('public', $1, 'USAGE') AS u`, [SCHEMA])).rows[0].u;
controler('PRIV-005', 'PUBLIC n’a aucun accès au schéma', publicSchema === false, String(publicSchema));

await db.close();

// --- 6. Preuve écrite ---------------------------------------------------------
const echecs = controles.filter((c) => c.resultat === 'FAIL');
const version = JSON.parse(readFileSync(join(ICI, 'node_modules', '@electric-sql', 'pglite', 'package.json'), 'utf8')).version;
const preuve = {
  reference: 'CORE-ERD-001-ADD-COM-01',
  statut: 'PROPOSED',
  moteur: `PGlite ${version} (PostgreSQL compilé en WebAssembly, base jetable en mémoire)`,
  schema: SCHEMA,
  journalFlyway: journal,
  total: controles.length,
  pass: controles.length - echecs.length,
  fail: echecs.length,
  controles,
};
mkdirSync(join(RACINE, 'evidence'), { recursive: true });
writeFileSync(join(RACINE, 'evidence', 'ddl-proof.json'), JSON.stringify(preuve, null, 2) + '\n', 'utf8');
console.log(`DDL core_communication : ${preuve.pass}/${preuve.total} contrôles PASS`);
for (const e of echecs) console.log(`  FAIL ${e.id} — ${e.controle} — ${e.details}`);
process.exit(echecs.length ? 1 : 0);
