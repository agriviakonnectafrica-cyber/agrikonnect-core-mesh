import { Platform } from 'react-native';

import type { PoliceStatut } from './logiqueStatuts';

/** Famille de police système utilisée pour chaque style de statut texte. */
export const FAMILLE_POLICE: Record<PoliceStatut, string | undefined> = {
  SANS: undefined,
  SERIF: Platform.select({ ios: 'Georgia', default: 'serif' }),
  MONO: Platform.select({ ios: 'Menlo', default: 'monospace' }),
  MANUSCRITE: Platform.select({ ios: 'Snell Roundhand', default: 'cursive' }),
};
