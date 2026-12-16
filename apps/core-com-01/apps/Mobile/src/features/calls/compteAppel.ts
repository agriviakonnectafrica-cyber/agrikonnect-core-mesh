/**
 * Demande du COMPTE D'APPEL système (CallKeep : ConnectionService sur
 * Android, CallKit sur iOS) — règle PURE, testée par tests/compte-appel.test.mts.
 *
 * Constat COMP-05-ANDROID-DEVBUILD-VERIFICATION-001 : la configuration
 * CallKeep était lancée dès le chargement du bundle (features/calls/background.ts),
 * ce qui ouvrait l'écran système « Paramètres d'appel » à CHAQUE ouverture de
 * l'application. Décision du fondateur (2026-12-16) : la demande n'est
 * déclenchée qu'au PREMIER APPEL, jamais à l'ouverture.
 *
 * Règle :
 * - à l'ouverture de l'application : aucune configuration ;
 * - au premier appel passé ou accepté par l'utilisateur (geste explicite) :
 *   configuration autorisée, la demande système peut apparaître ;
 * - une fois le compte activé (drapeau mémorisé sur l'appareil), la
 *   configuration est silencieuse et autorisée partout, y compris pour faire
 *   sonner un appel entrant application fermée ;
 * - avant ce premier appel, un appel entrant application fermée sonne par une
 *   notification haute priorité du canal `agrikonnect-calls` (repli).
 */

/** Clé du drapeau « compte d'appel déjà activé » (stockage chiffré de l'appareil). */
export const CLE_COMPTE_APPEL_ACTIVE = 'ak.calls.phone_account_ready';

/** Moment où la configuration est envisagée. */
export type MomentConfiguration = 'ouverture' | 'appel_utilisateur' | 'appel_entrant_arriere_plan';

/**
 * La configuration CallKeep (et donc la demande système éventuelle) peut-elle
 * être lancée maintenant ?
 */
export function peutConfigurerCompteAppel(moment: MomentConfiguration, dejaActive: boolean): boolean {
  if (dejaActive) return moment !== 'ouverture';
  return moment === 'appel_utilisateur';
}
