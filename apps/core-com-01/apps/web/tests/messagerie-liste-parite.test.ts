import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  apercuMessage,
  cleJour,
  construireFilWeb,
  drapeau,
  filtrerAppels,
  filtrerConversations,
  heureCourte,
  heureListe,
  horodatageListe,
  initiales,
  libelleJour,
  libelleSousTitre,
  libelleTypeOrg,
  teinte,
  trierConversations,
} from '@/features/messaging/listeConversations';

/**
 * Alignement de la liste des conversations Web sur Mobile V1 (référence).
 *  1. Parité de texte : les fonctions Web sont des copies À L'IDENTIQUE des
 *     fonctions Mobile (ListeUi.tsx, timeline.ts, app/messages/index.tsx).
 *  2. Parité de résultat : le code Mobile est exécuté (transpilé tel quel) et
 *     comparé au Web sur les MÊMES données de test.
 *  3. Comportement : recherche, tri, Aujourd'hui / Hier / jours précédents.
 */

const MOBILE = join(__dirname, '..', '..', 'Mobile', 'src');
const lire = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const SRC_LISTE_UI = lire(join(MOBILE, 'features', 'messaging', 'ui', 'ListeUi.tsx'));
const SRC_TIMELINE = lire(join(MOBILE, 'features', 'messaging', 'conversation', 'timeline.ts'));
const SRC_INDEX = lire(join(MOBILE, 'app', 'messages', 'index.tsx'));
const SRC_WEB = lire(join(__dirname, '..', 'src', 'features', 'messaging', 'listeConversations.ts'));

/** Déclaration complète (`function x` / `const x`) jusqu'à la fin de son bloc de premier niveau. */
function declaration(source: string, nom: string): string {
  const re = new RegExp(`^(?:export )?(?:function ${nom}\\b|const ${nom}\\b)`, 'm');
  const m = re.exec(source);
  if (!m) throw new Error(`déclaration introuvable : ${nom}`);
  const reste = source.slice(m.index);
  const fin = /\n(?:\}|\];|\} as const;|  \.join\(''\) \|\| '\?';)\n|;\n(?=\n)/.exec(reste);
  if (!fin) throw new Error(`fin introuvable : ${nom}`);
  return reste.slice(0, fin.index + fin[0].length).replace(/^export /, '').trim();
}

/** Exécute du TypeScript Mobile sans dépendance (types retirés par le compilateur). */
function executer<T>(code: string, exports: string[]): T {
  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function('exports', `${js}\nreturn { ${exports.join(', ')} };`)({}) as T;
}

const NOMS_LISTE_UI = ['TEINTES', 'teinte', 'initiales', 'heureListe', 'drapeau', 'TYPES_ORG', 'libelleTypeOrg', 'apercuMessage'];
const NOMS_TIMELINE = ['cleJour', 'libelleJour', 'heureCourte'];

describe('Parité de texte Web ⇄ Mobile', () => {
  it.each(NOMS_LISTE_UI)('ListeUi.tsx : %s recopié à l’identique', (nom) => {
    const mobile = declaration(SRC_LISTE_UI, nom);
    const web = declaration(SRC_WEB, nom);
    // Seul écart autorisé : le type de retour nommé de apercuMessage (Mobile : clé d'icône Ionicons).
    const norm = (s: string) => s.replace(/icone: IconeApercu \| null|icone: keyof typeof Ionicons\.glyphMap \| null/, 'icone: ICONE');
    expect(norm(web)).toBe(norm(mobile));
  });

  it.each(NOMS_TIMELINE)('timeline.ts : %s recopié à l’identique', (nom) => {
    expect(declaration(SRC_WEB, nom)).toBe(declaration(SRC_TIMELINE, nom));
  });

  it('index.tsx : même tri, même filtre de recherche, même sous-titre, même rafraîchissement', () => {
    // Tri par dernière activité décroissante.
    expect(SRC_INDEX).toContain('(a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()');
    expect(SRC_WEB).toContain('(a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()');
    // Recherche locale : titre, sous-titre, dernier message.
    for (const extrait of [
      "const q = listSearch.trim().toLowerCase();",
      "(c) => !q || [c.title ?? '', c.subtitle ?? '', c.lastMessage?.body ?? ''].join(' ').toLowerCase().includes(q),",
      "const who = call.initiator ? `${call.initiator.firstName ?? ''} ${call.initiator.lastName ?? ''}` : '';",
      'return !q || who.toLowerCase().includes(q);',
      "const [type, country] = subtitle.split(' · ');",
      'return typeLabel ? `${typeLabel}${country ? ` · ${drapeau(country)} ${country}` : \'\'}` : subtitle;',
      'heureListe(item.lastMessage?.createdAt ?? item.updatedAt, locale)',
      'refetchInterval: 6000,',
    ]) {
      expect(SRC_INDEX).toContain(extrait);
      expect(SRC_WEB.replace('const q = recherche.trim().toLowerCase();', 'const q = listSearch.trim().toLowerCase();') + lire(join(__dirname, '..', 'src', 'pages', 'app', 'Messages.tsx')).replace('heureListe(horodatageListe(conv), locale)', 'heureListe(item.lastMessage?.createdAt ?? item.updatedAt, locale)')).toContain(extrait);
    }
    expect(SRC_WEB).toContain('c.lastMessage?.createdAt ?? c.updatedAt');
  });
});

/* ───────── Parité de résultat sur les mêmes données ───────── */

type ModListe = { heureListe: typeof heureListe; initiales: typeof initiales; teinte: typeof teinte; drapeau: typeof drapeau; libelleTypeOrg: typeof libelleTypeOrg; apercuMessage: typeof apercuMessage };
type ModFil = {
  libelleJour: typeof libelleJour;
  heureCourte: typeof heureCourte;
  construireFil: (m: unknown[], a: unknown[], o: { moi: string; maintenant: number; locale?: 'fr' | 'en' }) => Array<{ kind: string; key: string; libelle?: string; heure?: string }>;
};
const mobileListe = executer<ModListe>(
  NOMS_LISTE_UI.map((n) => declaration(SRC_LISTE_UI, n)).join('\n\n').replace('keyof typeof Ionicons.glyphMap', 'string'),
  ['heureListe', 'initiales', 'teinte', 'drapeau', 'libelleTypeOrg', 'apercuMessage'],
);
const mobileFil = executer<ModFil>(SRC_TIMELINE, ['libelleJour', 'heureCourte', 'construireFil']);

/** « Maintenant » fixe : vendredi 4 décembre 2026, 15:30 (heure locale). */
const MAINTENANT = new Date(2026, 11, 4, 15, 30).getTime();
const local = (j: number, h: number, mn = 0, mois = 11, an = 2026) => new Date(an, mois, j, h, mn).toISOString();
const JEU = [
  { id: 'c_auj', title: 'Coopérative Kivu', subtitle: 'COOPERATIVE · CD', updatedAt: local(4, 9, 5), lastMessage: { body: 'Livraison confirmée', createdAt: local(4, 9, 5) } },
  { id: 'c_hier', title: 'Ben Mukendi', subtitle: 'INDIVIDUAL · CD', updatedAt: local(3, 18, 40), lastMessage: { body: '🎤 Note vocale', createdAt: local(3, 18, 40) } },
  { id: 'c_avh', title: 'Agro Sud', subtitle: 'COMPANY · CM', updatedAt: local(2, 7, 15), lastMessage: { body: '📍 Entrepôt\nlat 1', createdAt: local(2, 7, 15) } },
  { id: 'c_sem', title: 'Marie Nkulu', subtitle: 'INDIVIDUAL · SN', updatedAt: local(29, 12, 0, 10), lastMessage: { body: 'Merci', createdAt: local(29, 12, 0, 10) } },
  { id: 'c_vieux', title: 'Union Bandundu', subtitle: 'COOPERATIVE · CD', updatedAt: local(15, 8, 0, 9), lastMessage: null },
  { id: 'c_an', title: 'Ferme Lomami', subtitle: undefined, updatedAt: local(20, 10, 0, 11, 2025), lastMessage: { body: '📷 Photo', createdAt: local(20, 10, 0, 11, 2025) } },
];

describe('Parité de résultat Web ⇄ Mobile (mêmes données)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(MAINTENANT);
  });
  afterEach(() => vi.useRealTimers());

  it.each(['fr', 'en'])('heure de liste identique pour chaque conversation (%s)', (locale) => {
    for (const c of JEU) {
      const iso = c.lastMessage?.createdAt ?? c.updatedAt;
      expect(heureListe(iso, locale)).toBe(mobileListe.heureListe(iso, locale));
    }
  });

  it('initiales, teinte, aperçu, sous-titre identiques', () => {
    for (const c of JEU) {
      expect(initiales(c.title)).toBe(mobileListe.initiales(c.title));
      expect(teinte(c.id)).toEqual(mobileListe.teinte(c.id));
      expect(apercuMessage(c.lastMessage?.body)).toEqual(mobileListe.apercuMessage(c.lastMessage?.body));
      expect(libelleSousTitre(c.subtitle, 'fr')).toBe(
        c.subtitle
          ? (() => {
              const [type, country] = c.subtitle.split(' · ');
              const l = mobileListe.libelleTypeOrg(type, 'fr');
              return l ? `${l}${country ? ` · ${mobileListe.drapeau(country)} ${country}` : ''}` : c.subtitle;
            })()
          : null,
      );
    }
  });

  it.each(['fr', 'en'] as const)('fil : mêmes séparateurs de jour et mêmes heures que construireFil Mobile (%s)', (locale) => {
    const messages = [
      { id: 'm6', createdAt: local(4, 14, 2) },
      { id: 'm1', createdAt: local(20, 10, 0, 11, 2025) },
      { id: 'm4', createdAt: local(3, 22, 59) },
      { id: 'm3', createdAt: local(2, 0, 1) },
      { id: 'm2', createdAt: local(29, 12, 0, 10) },
      { id: 'm5', createdAt: local(4, 0, 0) },
      { id: 'm5b', createdAt: local(4, 0, 0) },
    ];
    const web = construireFilWeb(messages, { maintenant: MAINTENANT, locale }).map((e) => (e.kind === 'jour' ? `J:${e.libelle}` : `M:${e.key}@${e.heure}`));
    const mobile = mobileFil
      .construireFil(
        messages.map((m) => ({ local_temp_id: m.id, server_id: m.id, sender_id: 'u', content: '', attachments: [], local_media_uri: null, read_by: [], sync_status: 'SENT', created_at: Date.parse(m.createdAt) })),
        [],
        { moi: 'u', maintenant: MAINTENANT, locale },
      )
      .reverse() // Mobile : FlatList inversée ; Web : de haut en bas.
      .map((e) => (e.kind === 'jour' ? `J:${e.libelle}` : `M:${e.key}@${e.heure}`));
    expect(web).toEqual(mobile);
  });
});

/* ───────── Comportement attendu (tests 1 à 6) ───────── */

describe('Liste des conversations — comportement Mobile', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(MAINTENANT);
  });
  afterEach(() => vi.useRealTimers());

  it('1. recherche : titre, sous-titre et dernier message, sans casse ni espaces autour', () => {
    expect(filtrerConversations(JEU, '  kivu ').map((c) => c.id)).toEqual(['c_auj']);
    expect(filtrerConversations(JEU, 'LIVRAISON').map((c) => c.id)).toEqual(['c_auj']);
    expect(filtrerConversations(JEU, 'company').map((c) => c.id)).toEqual(['c_avh']);
    expect(filtrerConversations(JEU, 'inexistant')).toEqual([]);
    expect(filtrerConversations(JEU, '   ')).toHaveLength(JEU.length);
    expect(filtrerAppels([{ initiator: { firstName: 'Ben', lastName: 'Mukendi' } }, { initiator: null }], 'muk')).toHaveLength(1);
  });

  it('2. aujourd’hui : heure HH:MM dans la liste, « Aujourd’hui » dans le fil', () => {
    expect(heureListe(horodatageListe(JEU[0]), 'fr')).toBe('09:05');
    expect(libelleJour(Date.parse(local(4, 0, 0)), MAINTENANT, 'fr')).toBe("Aujourd'hui");
    expect(heureCourte(Date.parse(local(4, 9, 5)))).toBe('09:05');
  });

  it('3. hier : « Hier » (liste et fil), même à 23:59 / 00:00', () => {
    expect(heureListe(horodatageListe(JEU[1]), 'fr')).toBe('Hier');
    expect(heureListe(local(3, 23, 59), 'en')).toBe('Yesterday');
    expect(libelleJour(Date.parse(local(3, 23, 59)), MAINTENANT, 'fr')).toBe('Hier');
  });

  it('4. avant-hier : comme Mobile, jour de semaine abrégé dans la liste, date longue dans le fil (pas de libellé « Avant-hier » sur Mobile)', () => {
    const attenduListe = new Date(local(2, 7, 15)).toLocaleDateString('fr-FR', { weekday: 'short' });
    expect(heureListe(horodatageListe(JEU[2]), 'fr')).toBe(attenduListe);
    expect(libelleJour(Date.parse(local(2, 7, 15)), MAINTENANT, 'fr')).toBe(
      new Date(local(2, 7, 15)).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }),
    );
    expect(heureListe(horodatageListe(JEU[2]), 'fr')).not.toMatch(/avant-hier/i);
  });

  it('5. dates plus anciennes : jj/mm/aa dans la liste (≥ 7 jours), année affichée dans le fil si autre année', () => {
    expect(heureListe(horodatageListe(JEU[4]), 'fr')).toBe('15/10/26');
    expect(heureListe(horodatageListe(JEU[5]), 'fr')).toBe('20/12/25');
    expect(libelleJour(Date.parse(local(20, 10, 0, 11, 2025)), MAINTENANT, 'fr')).toBe('20 décembre 2025');
    expect(cleJour(Date.parse(local(20, 10, 0, 11, 2025)))).toBe('2025-12-20');
  });

  it('6. ordre chronologique : liste par dernière activité décroissante, fil croissant et stable', () => {
    const melange = [JEU[3], JEU[0], JEU[5], JEU[2], JEU[4], JEU[1]];
    expect(trierConversations(melange).map((c) => c.id)).toEqual(['c_auj', 'c_hier', 'c_avh', 'c_sem', 'c_vieux', 'c_an']);
    const fil = construireFilWeb(
      [
        { id: 'b', createdAt: local(4, 10, 0) },
        { id: 'a', createdAt: local(4, 10, 0) },
        { id: 'z', createdAt: local(3, 9, 0) },
      ],
      { maintenant: MAINTENANT },
    );
    expect(fil.map((e) => (e.kind === 'jour' ? e.libelle : e.key))).toEqual(['Hier', 'z', "Aujourd'hui", 'a', 'b']);
  });
});
