/**
 * Design tokens du PÉRIMÈTRE COMMUNICATION (CORE-MESH) : Messages, Appels,
 * Push et Offline. Directive UI/UX « palette naturelle » : quatre couleurs de
 * base, aucune couleur vive. Ne pas réutiliser ces jetons hors de ce périmètre.
 *
 * Palette de base (directive) :
 *   SAUGE         #A8C4A5  boutons, actions, éléments interactifs
 *   SAUGE_CLAIR   #E5EFE5  fonds secondaires, bulles, zones sélectionnées
 *   BLANC_NATUREL #F5F7F3  fonds principaux
 *   GRIS_VEGETAL  #DCE4DC  bordures, séparateurs, champs de saisie
 *
 * Nuances dérivées (lisibilité, WCAG AA — contrastes mesurés) :
 *   - texte sur SAUGE : encre #17231D (8,58:1). Le blanc y tombe à 1,89:1 :
 *     interdit sur SAUGE.
 *   - accent texte/icône : sauge profonde #3B5839 (7,38:1 sur le fond,
 *     6,74:1 sur SAUGE_CLAIR).
 *   - texte secondaire : #56655C (≥ 4,9:1 sur fond et bulles).
 *   - danger (refuser, raccrocher, échec) : rose terre ASSOURDI #E6CDC6,
 *     symbole #8A3B32 (5,3:1) — jamais seul : toujours libellé + icône.
 */
export const PALETTE_COMM = {
  sauge: '#A8C4A5',
  saugeClair: '#E5EFE5',
  blancNaturel: '#F5F7F3',
  grisVegetal: '#DCE4DC',
} as const;

export const COMM = {
  /* Surfaces */
  fond: PALETTE_COMM.blancNaturel,
  surface: '#FFFFFF',
  surfaceDouce: PALETTE_COMM.saugeClair,
  selection: PALETTE_COMM.saugeClair,
  bordure: PALETTE_COMM.grisVegetal,
  separateur: PALETTE_COMM.grisVegetal,
  champ: PALETTE_COMM.blancNaturel,

  /* Actions */
  action: PALETTE_COMM.sauge,
  actionAppuyee: '#97B694',
  actionDesactivee: PALETTE_COMM.grisVegetal,
  surAction: '#17231D',
  surActionDesactivee: '#7C8A80',

  /* Texte */
  texte: '#17231D',
  texteSecondaire: '#56655C',
  accent: '#3B5839',

  /* Bulles de messages */
  bulleMienne: PALETTE_COMM.saugeClair,
  bulleMienneBordure: '#CFE0CE',
  bulleAutre: '#FFFFFF',
  bulleAutreBordure: PALETTE_COMM.grisVegetal,

  /* États (sans couleurs fortes) */
  enLigne: PALETTE_COMM.sauge,
  horsLigne: '#B9C3BB',
  enAttente: PALETTE_COMM.saugeClair,
  danger: '#E6CDC6',
  surDanger: '#8A3B32',
  dangerBordure: '#D9B7AE',

  /* Voiles */
  voile: 'rgba(23, 35, 29, 0.38)',
  ombre: 'rgba(59, 88, 57, 0.10)',
} as const;

/** Dégradés subtils, uniquement entre nuances de la palette. */
export const DEGRADES_COMM = {
  fond: [PALETTE_COMM.blancNaturel, PALETTE_COMM.saugeClair] as const,
  action: ['#B4CDB1', PALETTE_COMM.sauge] as const,
  appel: [PALETTE_COMM.blancNaturel, PALETTE_COMM.saugeClair, '#D3E3D2'] as const,
} as const;
