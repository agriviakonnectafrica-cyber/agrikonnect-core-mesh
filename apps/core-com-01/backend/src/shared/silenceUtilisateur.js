/**
 * Heures de silence PERSONNELLES (profil de communication, `comm_profiles`).
 *
 * Chaque utilisateur peut couper le réveil des notifications Push « ordinaires »
 * pendant ses heures de repos (le SMS ne fait plus partie de COMP-05 depuis le
 * 2026-12-16 ; il relève de COMP-06 / CORE-INT-01).
 *
 * Exceptions volontaires :
 *  - les sonneries d'appel (`APPEL_ENTRANT`) et leur fin (`APPEL_TERMINE`)
 *    passent toujours : un appel est une action humaine en direct.
 * La notification IN_APP reste écrite : rien n'est perdu, seul le réveil l'est.
 */
import { prisma } from '../config/prisma.js';
import { env } from '../config/env.js';
import { dansFenetreSilence } from './quietHours.js';

export const MOTIF_HEURE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Valeurs par défaut proposées (`COMM_QUIET_*`, `COMM_DEFAULT_TIMEZONE`). */
export const silenceParDefaut = () => ({
  start: process.env.COMM_QUIET_START || env.COMM_QUIET_START || '21:00',
  end: process.env.COMM_QUIET_END || env.COMM_QUIET_END || '06:00',
  timezone: process.env.COMM_DEFAULT_TIMEZONE || env.COMM_DEFAULT_TIMEZONE || 'Africa/Kinshasa',
});

/** Fenêtre effective d'un profil (pure) ; `null` si désactivée. */
export const fenetreUtilisateur = (profil, defauts = silenceParDefaut()) => {
  if (!profil?.quietHoursEnabled) return null;
  return {
    debut: profil.quietHoursStart ?? defauts.start,
    fin: profil.quietHoursEnd ?? defauts.end,
    fuseau: profil.timezone ?? defauts.timezone,
  };
};

/**
 * L'utilisateur est-il dans ses heures de silence à cet instant ?
 * Un profil illisible (table absente, base indisponible) ne coupe rien.
 */
export const enSilenceUtilisateur = async (userId, maintenant = new Date(), db = prisma) => {
  if (!userId) return false;
  try {
    const profil = await db.commProfile.findUnique({
      where: { userId },
      select: { quietHoursEnabled: true, quietHoursStart: true, quietHoursEnd: true, timezone: true },
    });
    const fenetre = fenetreUtilisateur(profil);
    return fenetre ? dansFenetreSilence(maintenant, fenetre).silencieux : false;
  } catch {
    return false;
  }
};
