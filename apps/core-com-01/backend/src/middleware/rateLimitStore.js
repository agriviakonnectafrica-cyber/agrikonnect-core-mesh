/**
 * Audit M-11 — magasin de compteurs PARTAGÉ pour `express-rate-limit`.
 *
 * Le magasin mémoire par défaut est remis à zéro à chaque redémarrage ou
 * déploiement, et chaque instance Render a le sien : un plafond de 10 essais
 * devient 10 × N instances, et un redéploiement efface les compteurs
 * anti-bruteforce. Ici, les compteurs vivent dans PostgreSQL (table
 * `rate_limit_hits`, RLS activée, aucun accès anon/authenticated) : une seule
 * requête atomique (`INSERT … ON CONFLICT … RETURNING`) par appel limité.
 *
 * Réservé aux limiteurs SENSIBLES (authentification, contact, import) : le
 * limiteur global reste en mémoire pour ne pas ajouter un aller-retour SQL à
 * chaque requête de l'API.
 *
 * Panne de la base (FAIL-SAFE, jamais fail-open) : chaque appel en erreur est
 * compté dans un magasin MÉMOIRE de repli (`MagasinPartageAvecRepli`), avec le
 * même plafond et la même fenêtre. La protection anti-bruteforce reste donc
 * active pendant une coupure ; une alerte est journalisée et envoyée à Sentry
 * (au plus une fois par minute et par limiteur).
 */
import * as Sentry from '@sentry/node';
import { MemoryStore } from 'express-rate-limit';
import { prisma } from '../config/prisma.js';
import { logger } from '../shared/http/logger.js';

/** Purge des compteurs expirés : environ une fois tous les 500 incréments. */
const PROBABILITE_PURGE = 1 / 500;

export class PostgresRateLimitStore {
  /** @param {string} prefixe espace de noms du limiteur (deux limiteurs ne partagent jamais un compteur) */
  constructor(prefixe, db = prisma) {
    this.prefix = `${prefixe}:`;
    this.db = db;
    this.localKeys = false;
    this.windowMs = 60_000;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  cle(key) {
    return `${this.prefix}${key}`;
  }

  async increment(key) {
    const [ligne] = await this.db.$queryRaw`
      INSERT INTO rate_limit_hits (key, hits, reset_at)
      VALUES (${this.cle(key)}, 1, now() + (${this.windowMs} * interval '1 millisecond'))
      ON CONFLICT (key) DO UPDATE SET
        hits = CASE WHEN rate_limit_hits.reset_at <= now() THEN 1 ELSE rate_limit_hits.hits + 1 END,
        reset_at = CASE WHEN rate_limit_hits.reset_at <= now() THEN EXCLUDED.reset_at ELSE rate_limit_hits.reset_at END
      RETURNING hits, reset_at`;
    if (Math.random() < PROBABILITE_PURGE) {
      this.db.$executeRaw`DELETE FROM rate_limit_hits WHERE reset_at < now() - interval '1 hour'`.catch(() => {});
    }
    return { totalHits: Number(ligne.hits), resetTime: new Date(ligne.reset_at) };
  }

  async get(key) {
    const [ligne] = await this.db.$queryRaw`
      SELECT hits, reset_at FROM rate_limit_hits WHERE key = ${this.cle(key)} AND reset_at > now()`;
    return ligne ? { totalHits: Number(ligne.hits), resetTime: new Date(ligne.reset_at) } : undefined;
  }

  async decrement(key) {
    await this.db.$executeRaw`
      UPDATE rate_limit_hits SET hits = GREATEST(hits - 1, 0) WHERE key = ${this.cle(key)}`;
  }

  async resetKey(key) {
    await this.db.$executeRaw`DELETE FROM rate_limit_hits WHERE key = ${this.cle(key)}`;
  }
}

/** Intervalle minimal entre deux alertes de repli d'un même limiteur. */
export const INTERVALLE_ALERTE_MS = 60_000;

/**
 * Magasin partagé avec repli mémoire (audit M-11, fail-safe).
 *
 * - Base disponible : compteur PostgreSQL partagé entre instances.
 * - Erreur PostgreSQL : le même appel est compté dans un `MemoryStore` local ;
 *   la requête est limitée exactement comme d'habitude, jamais laissée passer.
 * - Alerte : `logger.error` + `Sentry.captureException` (limitées dans le temps).
 * `decrement` / `resetKey` sont appliqués aux deux magasins.
 */
export class MagasinPartageAvecRepli {
  constructor(prefixe, { principal = new PostgresRateLimitStore(prefixe), repli = new MemoryStore(), alerter } = {}) {
    this.prefixe = prefixe;
    this.principal = principal;
    this.repli = repli;
    this.localKeys = false;
    this.prefix = `${prefixe}:`;
    this.derniereAlerte = 0;
    this.alerter = alerter ?? ((erreur) => {
      logger.error(`Limiteur « ${prefixe} » : magasin PostgreSQL indisponible, repli sur le magasin mémoire.`, erreur?.message ?? erreur);
      Sentry.captureException(erreur, { tags: { composant: 'rate-limit-store', limiteur: prefixe }, level: 'error' });
    });
    /** Nombre d'appels servis par le repli (observabilité et tests). */
    this.appelsEnRepli = 0;
  }

  init(options) {
    this.principal.init?.(options);
    this.repli.init?.(options);
  }

  signaler(erreur) {
    this.appelsEnRepli += 1;
    const maintenant = Date.now();
    if (maintenant - this.derniereAlerte >= INTERVALLE_ALERTE_MS) {
      this.derniereAlerte = maintenant;
      try { this.alerter(erreur); } catch { /* l'alerte ne doit jamais casser le limiteur */ }
    }
  }

  async increment(key) {
    try {
      return await this.principal.increment(key);
    } catch (erreur) {
      this.signaler(erreur);
      return this.repli.increment(key);
    }
  }

  async get(key) {
    try {
      return await this.principal.get(key);
    } catch (erreur) {
      this.signaler(erreur);
      return this.repli.get(key);
    }
  }

  async decrement(key) {
    await this.repli.decrement(key);
    try { await this.principal.decrement(key); } catch (erreur) { this.signaler(erreur); }
  }

  async resetKey(key) {
    await this.repli.resetKey(key);
    try { await this.principal.resetKey(key); } catch (erreur) { this.signaler(erreur); }
  }

  shutdown() {
    this.repli.shutdown?.();
  }
}
