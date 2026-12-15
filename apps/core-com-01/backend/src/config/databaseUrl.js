/**
 * Contrôle du mode de connexion à Postgres (Supabase), sans jamais exposer
 * l'adresse : seuls l'hôte de type « pooler », le port et les paramètres sont lus.
 *
 * Le pooler Supabase en mode **session** (port 5432 sur `*.pooler.supabase.com`)
 * réserve une connexion serveur par client, plafonnée par `pool_size` (15 sur
 * l'offre de base) pour TOUT le projet. Chaque processus Prisma ouvre par défaut
 * `2 × CPU + 1` connexions : l'API locale, l'API Render et un script suffisent à
 * atteindre le plafond, et les requêtes échouent en 500
 * (`EMAXCONNSESSION max clients reached in session mode`).
 *
 * À l'exécution, l'API doit passer par le mode **transaction** (port 6543,
 * `pgbouncer=true`) avec un `connection_limit` explicite. `DIRECT_URL` (5432)
 * reste réservée aux migrations.
 *
 * @param {{ DATABASE_URL?: string }} cfg
 * @returns {{ avertissements: string[] }}
 */
export const verifierUrlBase = (cfg) => {
  const avertissements = [];
  let url;
  try {
    url = new URL(String(cfg.DATABASE_URL ?? ''));
  } catch {
    return { avertissements };
  }

  const estPoolerSupabase = url.hostname.endsWith('.pooler.supabase.com');
  const port = url.port || '5432';
  const params = url.searchParams;

  if (estPoolerSupabase && port === '5432') {
    avertissements.push(
      'DATABASE_URL utilise le pooler Supabase en mode session (port 5432) : '
      + 'connexions plafonnées pour tout le projet (EMAXCONNSESSION). '
      + 'Utilise le port 6543 avec ?pgbouncer=true&connection_limit=5.',
    );
  }
  if (estPoolerSupabase && port === '6543' && params.get('pgbouncer') !== 'true') {
    avertissements.push(
      'DATABASE_URL vise le mode transaction (6543) sans pgbouncer=true : '
      + 'Prisma doit désactiver les requêtes préparées (ajoute pgbouncer=true).',
    );
  }
  if (estPoolerSupabase && !params.has('connection_limit')) {
    avertissements.push(
      'DATABASE_URL sans connection_limit : Prisma ouvre 2 × CPU + 1 connexions '
      + 'par processus. Ajoute connection_limit=5.',
    );
  }
  return { avertissements };
};

/** `connection_limit` posé quand l'URL n'en fixe pas (voir docs/SUPABASE_CONNEXIONS.md). */
export const CONNECTION_LIMIT_PAR_DEFAUT = '5';

/**
 * URL d'EXÉCUTION de Prisma, corrigée pour le pooler Supabase — l'avertissement
 * de démarrage ne suffisait pas : une API déployée avec une URL incomplète
 * répondait 500 sur les routes qui enchaînent plusieurs requêtes (liste des
 * conversations, fil de messages), alors qu'une route à requête unique passait.
 *
 * - pooler en mode session (5432) → mode transaction (6543), seul adapté à
 *   l'exécution (EMAXCONNSESSION : 15 connexions pour TOUT le projet) ;
 * - mode transaction sans `pgbouncer=true` → ajouté (requêtes préparées
 *   désactivées ; sinon « prepared statement already exists ») ;
 * - sans `connection_limit` → `connection_limit=5`.
 *
 * Hors pooler Supabase (base locale, Postgres embarqué des tests), ou URL déjà
 * conforme : `null`, l'URL de l'environnement est utilisée telle quelle.
 * `DIRECT_URL` (migrations) n'est jamais modifiée. Renvoie aussi la liste des
 * corrections appliquées, sans jamais l'adresse ni le mot de passe.
 *
 * @param {string | undefined} databaseUrl
 * @returns {{ url: string | null, corrections: string[] }}
 */
export const urlExecutionPrisma = (databaseUrl) => {
  let url;
  try {
    url = new URL(String(databaseUrl ?? ''));
  } catch {
    return { url: null, corrections: [] };
  }
  if (!url.hostname.endsWith('.pooler.supabase.com')) return { url: null, corrections: [] };
  /*
   * Schéma ISOLÉ (`schema=` autre que `public`, ex. la base de test
   * `comm_offline_test`) : URL conservée en mode session. En mode transaction,
   * le `search_path` posé à la connexion n'est pas garanti d'une transaction à
   * l'autre : un SQL brut non qualifié pourrait alors viser `public`.
   */
  const schema = url.searchParams.get('schema');
  if (schema && schema !== 'public') return { url: null, corrections: [] };

  const corrections = [];
  if ((url.port || '5432') === '5432') {
    url.port = '6543';
    corrections.push('mode session (5432) → mode transaction (6543)');
  }
  if (url.searchParams.get('pgbouncer') !== 'true') {
    url.searchParams.set('pgbouncer', 'true');
    corrections.push('pgbouncer=true ajouté');
  }
  if (!url.searchParams.has('connection_limit')) {
    url.searchParams.set('connection_limit', CONNECTION_LIMIT_PAR_DEFAUT);
    corrections.push(`connection_limit=${CONNECTION_LIMIT_PAR_DEFAUT} ajouté`);
  }
  return corrections.length > 0 ? { url: url.toString(), corrections } : { url: null, corrections };
};
