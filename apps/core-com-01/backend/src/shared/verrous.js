/**
 * Attente BORNÉE d'un verrou consultatif transactionnel (TX-1, TX-3).
 *
 * Problème mesuré (TX3-7b, TX1-C4c, TX3-C4c) : une requête qui attend un
 * `pg_advisory_xact_lock` garde sa connexion du pool. L'attente n'était bornée
 * que par le délai de la transaction interactive (5 s) : la requête finissait
 * en 422 « Erreur base de données (P2028) », lu comme un refus définitif par
 * les clients, et des attentes simultanées épuisaient le pool de l'instance.
 *
 * `SET LOCAL lock_timeout` (portée : la transaction courante, compatible avec
 * PgBouncer en mode transaction) arrête l'attente au bout de
 * `DELAI_ATTENTE_VERROU`. PostgreSQL lève 55P03, traduit en 503
 * `DB_LOCK_TIMEOUT` réessayable (shared/http/errorHandler.js). La section
 * protégée dure quelques millisecondes : 1 s n'est atteint qu'en cas de
 * contention anormale.
 *
 * Utilisé par la récupération de compte (TX-1), la création et la modification de
 * groupe (TX-3) et l’ouverture de conversation (TX-2, R-12). Les verrous des tâches
 * et de l’idempotence sont non bloquants (`pg_try_advisory_xact_lock`) : inchangés.
 */
export const DELAI_ATTENTE_VERROU = '1s';

// Gabarit SANS interpolation (`SET` n'accepte pas de paramètre lié) : aucune API « Unsafe ».
// La valeur littérale doit rester égale à DELAI_ATTENTE_VERROU.
export const borneAttenteVerrou = (tx) => tx.$executeRaw`SET LOCAL lock_timeout = '1s'`;
