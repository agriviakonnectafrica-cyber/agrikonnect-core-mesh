import { createTestContext, TestContext, uniqueCode } from '../helpers/test-runtime';

/**
 * Garanties d'infrastructure contre les services RÉELS : isolation de schéma,
 * privilèges des rôles, atomicité Outbox, health/ready et cache publié.
 */
describe('CORE-MDM-01 — infrastructure et garanties transactionnelles', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });

  afterAll(async () => {
    if (ctx) await ctx.close();
  });

  function json(token: string) {
    return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  }

  it('reste confiné au schéma core_reference_data (isolation SQL)', async () => {
    const identity = await ctx.database.query<{ current_user: string; search_path: string; database: string }>(
      `SELECT current_user, current_setting('search_path') AS search_path, current_database() AS database`
    );
    expect(identity.rows[0]!.current_user).toBe('core_mdm_01_runtime');
    // Le search_path de connexion est forcé par DatabaseService.
    expect(identity.rows[0]!.search_path).toContain('core_reference_data');
    expect(identity.rows[0]!.database).toBe('AGRIKONNECT_DB_01');

    // Toute référence à un schéma tiers est bloquée AVANT d'atteindre PostgreSQL.
    await expect(ctx.database.query('SELECT 1 FROM core_audit_event.audit_record LIMIT 1'))
      .rejects.toThrow(/hors schéma propriétaire/);
    await expect(ctx.database.query('SELECT 1 FROM public.pg_stat_activity LIMIT 1'))
      .rejects.toThrow(/hors schéma propriétaire/);
  });

  it('n\'accorde au rôle runtime aucun privilège de suppression', async () => {
    const info = await ctx.database.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.role_table_grants
       WHERE grantee='core_mdm_01_runtime' AND privilege_type='DELETE'`
    );
    expect(info.rows).toHaveLength(0);
    // `information_schema.role_schema_grants` n'existe pas : la vue
    // `applicable_roles` + `has_schema_privilege` sont les sources normalisées.
    const schemaUsage = await ctx.database.query<{ usage: boolean; create: boolean }>(
      `SELECT has_schema_privilege(current_user, current_schema(), 'USAGE') AS usage,
              has_schema_privilege(current_user, current_schema(), 'CREATE') AS create`
    );
    expect(schemaUsage.rows[0]!.usage).toBe(true);
    expect(schemaUsage.rows[0]!.create).toBe(false);
    // Les triggers restent actifs pour le runtime (aucun BYPASS).
    const triggers = await ctx.database.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
       JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='core_reference_data' AND NOT t.tgisinternal ORDER BY tgname`
    );
    expect(triggers.rows.map((row) => row.tgname)).toEqual(expect.arrayContaining([
      'trg_reference_version_published_guard', 'trg_reference_item_published_guard',
      'trg_reference_change_history_append_only', 'trg_reference_version_temporal_guard',
      'trg_reference_item_hierarchy_guard', 'trg_reference_item_code_guard'
    ]));
  });

  it('écrit la ligne métier ET l\'événement Outbox dans la même transaction', async () => {
    const code = uniqueCode('ATOM');
    const domain = await ctx.http.post('/api/v1/reference-domains').set(json(ctx.tokens.editor))
      .set('idempotency-key', `d-${code}`).send({ domainCode: code, domainName: 'Atomicité' }).expect(201);

    const outbox = await ctx.database.query<{
      event_type: string; correlation_id: string; schema_version: string; partition_key: string;
      data_classification: string; producer_instance: string; traceparent: string;
      payload: Record<string, unknown>;
    }>('SELECT * FROM technical_outbox_event WHERE aggregate_id=$1', [domain.body.id]);
    expect(outbox.rows).toHaveLength(1);
    const event = outbox.rows[0]!;
    expect(event.event_type).toBe('reference.domain.created.v1');
    expect(event.schema_version).toBe('1.0.0');
    expect(event.partition_key).toBe(domain.body.id);
    expect(event.data_classification).toBe('INTERNE');
    expect(event.producer_instance).toMatch(/^CORE-MDM-01-/);
    expect(event.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/);
    expect(event.payload).toEqual({
      domainId: domain.body.id, domainCode: code, domainName: 'Atomicité', status: 'ACTIVE'
    });
    expect(event.correlation_id).toEqual(expect.any(String));
  });

  it('ne laisse AUCUNE trace (métier ni Outbox) quand une transition échoue', async () => {
    const code = uniqueCode('ROLL');
    const domain = await ctx.http.post('/api/v1/reference-domains').set(json(ctx.tokens.editor))
      .set('idempotency-key', `d-${code}`).send({ domainCode: code, domainName: 'Rollback' }).expect(201);
    const version = await ctx.http.post(`/api/v1/reference-domains/${domain.body.id}/versions`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `v-${code}`).send({ effectiveFrom: '2035-01-01' }).expect(201);

    const before = await ctx.database.query<{ count: string }>(
      'SELECT count(*) AS count FROM technical_outbox_event WHERE aggregate_id=$1', [version.body.id]
    );
    // Version vide : la validation échoue APRÈS l'écriture de l'état d'idempotence.
    const failed = await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set(json(ctx.tokens.validator)).set('idempotency-key', `t-${code}`)
      .send({ targetStatus: 'VALIDATED' }).expect(422);
    expect(failed.body.code).toBe('VERSION_EMPTY');

    const status = await ctx.database.query<{ version_status: string }>(
      'SELECT version_status FROM reference_version WHERE id=$1', [version.body.id]
    );
    expect(status.rows[0]!.version_status).toBe('DRAFT');
    const after = await ctx.database.query<{ count: string }>(
      'SELECT count(*) AS count FROM technical_outbox_event WHERE aggregate_id=$1', [version.body.id]
    );
    expect(after.rows[0]!.count).toBe(before.rows[0]!.count);
    // L'idempotence a bien été ouverte puis refermée par le rollback : aucune ligne SUCCEEDED.
    const idem = await ctx.database.query<{ record_state: string }>(
      `SELECT record_state FROM technical_idempotency_record WHERE idempotency_key=$1`, [`t-${code}`]
    );
    expect(idem.rows).toHaveLength(0);
  });

  it('sert health/live et health/ready (PG + Vault + Redis réels) et expose les métriques', async () => {
    const live = await ctx.http.get('/health/live').expect(200);
    expect(live.body).toMatchObject({ status: 'UP', service: 'CORE-MDM-01' });

    const ready = await ctx.http.get('/health/ready').expect(200);
    expect(ready.body.status).toBe('UP');
    expect(ready.body.checks).toEqual({ postgresql: { status: 'UP' }, vault: { status: 'UP' }, redis: { status: 'UP' } });
    // La configuration exposée est celle du catalogue externe, pas une constante.
    expect(ready.body.configuration.pagination).toEqual({ defaultLimit: 50, maxLimit: 200 });

    // Un lecture de version publiée alimente le cache (MDM-01-D11) : la métrique
    // n'est émise qu'à partir du premier événement, elle est donc provoquée ici.
    // Test autonome (Phase 5) : sur bases neuves, aucune version publiée n'existe
    // si ce fichier passe avant les autres ; elle est alors créée et publiée ici,
    // par l'API réelle et les mêmes rôles que les autres suites.
    const published = await ctx.database.query<{ id: string }>(
      `SELECT id FROM reference_version WHERE version_status IN ('PUBLISHED','DEPRECATED','RETIRED') LIMIT 1`
    );
    let versionPubliee = published.rows[0]?.id;
    if (!versionPubliee) {
      const code = uniqueCode('INFC');
      const domaine = await ctx.http.post('/api/v1/reference-domains').set(json(ctx.tokens.editor))
        .set('idempotency-key', `d-${code}`).send({ domainCode: code, domainName: 'Cache publié' }).expect(201);
      const version = await ctx.http.post(`/api/v1/reference-domains/${domaine.body.id}/versions`).set(json(ctx.tokens.editor))
        .set('idempotency-key', `v-${code}`).send({ effectiveFrom: '2038-01-01' }).expect(201);
      await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/items`).set(json(ctx.tokens.editor))
        .set('idempotency-key', `i-${code}`).send({ itemCode: 'C', itemLabel: 'C', attributes: {} }).expect(201);
      await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`).set(json(ctx.tokens.validator))
        .set('idempotency-key', `t1-${code}`).send({ targetStatus: 'VALIDATED' }).expect(200);
      await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`).set(json(ctx.tokens.publisher))
        .set('idempotency-key', `t2-${code}`).send({ targetStatus: 'PUBLISHED' }).expect(200);
      versionPubliee = version.body.id as string;
    }
    await ctx.http.get(`/api/v1/reference-versions/${versionPubliee}`).set(json(ctx.tokens.reader)).expect(200);
    await ctx.http.get(`/api/v1/reference-versions/${versionPubliee}`).set(json(ctx.tokens.reader)).expect(200);
    const metricsResponse = await ctx.http.get('/metrics').expect(200);
    expect(metricsResponse.headers['content-type']).toContain('text/plain');
    expect(metricsResponse.text).toContain('core_http_requests_total');
    expect(metricsResponse.text).toContain('core_mdm_cache_events_total');
  });

  // Option B1 (2026-12-18) : la profondeur ne vient plus d'un réglage de rôle (refusé par Render)
  // mais de chaque transaction d'écriture. Le test prouve la valeur posée, sa portée locale
  // (aucune fuite vers la connexion) et l'application effective par le déclencheur SQL.
  it('pose la profondeur de hiérarchie dans la transaction d\'écriture, sans réglage de rôle (option B1)', async () => {
    expect(ctx.policy.hierarchyMaxDepth).toBe(32);
    const lire = async (client?: import('pg').PoolClient) => {
      const sql = `SELECT current_setting('app.mdm_hierarchy_max_depth', true) AS value`;
      const r = client ? await ctx.database.transactionQuery<{ value: string | null }>(client, sql) : await ctx.database.query<{ value: string | null }>(sql);
      return r.rows[0]!.value;
    };
    const avant = await lire();
    const dedans = await ctx.database.transaction(async (client) => {
      await ctx.repository.appliquerProfondeurHierarchie(client);
      return lire(client);
    });
    expect(dedans).toBe(String(ctx.policy.hierarchyMaxDepth));
    // Portée transactionnelle : la VALEUR ne survit pas au COMMIT (set_config local). PostgreSQL
    // laisse le paramètre personnalisé défini mais vide ('') sur la connexion qui l'a posé : le
    // déclencheur, qui lit sans valeur par défaut, y échoue donc comme sur une connexion neuve.
    const apres = await lire();
    expect(apres).not.toBe(dedans);
    expect([avant, '']).toContain(apres);
    // Le déclencheur applique bien la valeur de transaction : avec une profondeur de 1, réaffecter
    // le même parent à un élément qui EN A un est refusé (profondeur ≥ 2), message exact exigé.
    const enfant = await ctx.database.query<{ id: string }>('SELECT id FROM reference_item WHERE parent_item_id IS NOT NULL LIMIT 1');
    expect(enfant.rows.length).toBe(1);
    await expect(ctx.database.transaction(async (client) => {
      await ctx.database.transactionQuery(client, `SELECT set_config('app.mdm_hierarchy_max_depth', '1', true)`);
      await ctx.database.transactionQuery(client, 'UPDATE reference_item SET parent_item_id = parent_item_id WHERE id = $1', [enfant.rows[0]!.id]);
    })).rejects.toThrow(/Profondeur de hiérarchie MDM dépassée/);
  });

  it('conserve la lisibilité des anciennes versions (temporalité MDM-01-D14)', async () => {
    const codes = await ctx.database.query<{ version_number: string; version_status: string }>(
      'SELECT version_number, version_status FROM reference_version ORDER BY version_number'
    );
    expect(codes.rows.length).toBeGreaterThan(0);
    for (const row of codes.rows) {
      expect(['DRAFT', 'VALIDATED', 'PUBLISHED', 'DEPRECATED', 'RETIRED']).toContain(row.version_status);
      expect(Number(row.version_number)).toBeGreaterThan(0);
    }
  });
});
