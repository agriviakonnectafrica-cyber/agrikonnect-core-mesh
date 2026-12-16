import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { INFRA } from '../chemins';
import { loadOutboxSources } from '../../src/connector/outbox-connector';

/**
 * Préparation du relais d'outbox COMP-05 (lot CORE-MESH-PREPROD-FINISH-001).
 *
 * La source `comm_outbox_events` est DÉCLARÉE dans `outbox-sources.json`
 * (clé `declaredSources`) mais NE DOIT PAS être collectée : aucun flux vers V1
 * avant la validation écrite du fondateur. Ces tests verrouillent cette règle :
 * si quelqu'un déplace la source dans `sources` ou lui donne un droit d'écriture,
 * le test échoue.
 */
const FICHIER = join(INFRA, 'config/outbox-sources.json');

interface SourceDeclaree {
  sourceName: string;
  database: string;
  schema: string;
  table: string;
  connectorRole: string;
  access: string;
  writeAccess: string;
  collection: string;
}

const brut = JSON.parse(readFileSync(FICHIER, 'utf8')) as {
  sources: Array<{ table: string; schema: string }>;
  declaredSources?: SourceDeclaree[];
};

describe('Contrat d’accès Outbox — source COMP-05 déclarée, non collectée', () => {
  it('le chargeur d’EVT-02 ne collecte que les 4 sources actives', () => {
    const actives = loadOutboxSources(FICHIER).map((s) => s.sourceName);
    expect(actives).toEqual(['core-mdm-01', 'core-mdm-02', 'core-evt-01', 'core-evt-02']);
  });

  it('comm_outbox_events n’apparaît dans aucune source collectée', () => {
    expect(brut.sources.some((s) => s.table === 'comm_outbox_events' || s.schema === 'core_communication')).toBe(false);
  });

  it('la source COMP-05 est déclarée en lecture seule, collecte désactivée', () => {
    const comm = (brut.declaredSources ?? []).find((s) => s.table === 'comm_outbox_events');
    expect(comm).toMatchObject({
      sourceName: 'core-com-01',
      database: 'AGRIKONNECT_DB_02',
      schema: 'core_communication',
      connectorRole: 'core_evt_02_comm_outbox_reader',
      access: 'SELECT',
      writeAccess: 'none',
      collection: 'disabled'
    });
  });

  it('le rôle lecteur COMP-05 est distinct du connecteur qui marque les outbox', () => {
    const comm = (brut.declaredSources ?? []).find((s) => s.table === 'comm_outbox_events');
    expect(comm?.connectorRole).not.toBe('core_evt_02_outbox_connector');
  });
});
