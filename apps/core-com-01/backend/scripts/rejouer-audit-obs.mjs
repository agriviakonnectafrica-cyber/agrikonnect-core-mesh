#!/usr/bin/env node
/**
 * Procédure de rejeu des actes d'audit en LETTRE MORTE (relais COMP-05 → COMP-01).
 *
 * Un acte passe en lettre morte quand le relais `audit.relayToObs` a échoué
 * `maxTentatives` fois (alerte ERROR `audit_obs.lettre_morte`). Il n'est jamais
 * supprimé : ce script remet son compteur à zéro pour que le relais le retente.
 * Aucun doublon possible dans OBS : la clé d'idempotence `com01-audit-<id>` est
 * stable.
 *
 * Usage (sur le serveur COMP-05, avec sa configuration habituelle) :
 *   node scripts/rejouer-audit-obs.mjs                 → SIMULATION : compte et motifs, rien n'est modifié
 *   node scripts/rejouer-audit-obs.mjs --confirmer     → rejeu de toutes les lettres mortes
 *   node scripts/rejouer-audit-obs.mjs --confirmer --ids <uuid>,<uuid>   → rejeu ciblé
 *
 * Avant de confirmer : corriger la cause indiquée par les motifs (COMP-01
 * injoignable, clé Vault Transit, quota…), sinon les actes repasseront en
 * lettre morte après `maxTentatives` nouveaux essais. Sortie : JSON, sans PII.
 */
import { rejouerLettresMortes, MAX_TENTATIVES_DEFAUT } from '../src/shared/relaisAuditObs.js';

const args = process.argv.slice(2);
const confirmer = args.includes('--confirmer');
const indexIds = args.indexOf('--ids');
const ids = indexIds >= 0 ? String(args[indexIds + 1] ?? '').split(',').map((v) => v.trim()).filter(Boolean) : null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (ids && (ids.length === 0 || ids.some((id) => !UUID.test(id)))) {
  console.error('--ids attend une liste d’UUID séparés par des virgules.');
  process.exit(2);
}

// Import différé : la configuration (base) n'est chargée qu'au lancement réel.
const { prisma } = await import('../src/config/prisma.js');
try {
  const bilan = await rejouerLettresMortes({ db: prisma, maxTentatives: MAX_TENTATIVES_DEFAUT, auditEventIds: ids, simulation: !confirmer });
  console.log(JSON.stringify({ mode: confirmer ? 'rejeu' : 'simulation', ...bilan }));
} finally {
  await prisma.$disconnect();
}
