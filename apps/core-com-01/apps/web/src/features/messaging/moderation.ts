/**
 * Signalement d'un message, blocage individuel et archivage d'une discussion —
 * règles partagées Web / Mobile
 * (copie identique : apps/Mobile/src/features/messaging/moderation.ts,
 * parité vérifiée par les tests des deux applications).
 *
 * Elles reprennent SANS les modifier les règles du serveur :
 *  - `POST /messaging/messages/:id/report` (permission `messages.write`) :
 *    P-02 (R-3, D-5, D-6) — les nouveaux clients n'envoient QUE l'un des six
 *    motifs normalisés, avec une précision facultative (`details`) ; un
 *    doublon renvoie le signalement existant (`replayed`) : c'est un succès ;
 *    message invisible ou hors conversation : 404 ; motif refusé : 422 ;
 *  - `POST` / `DELETE /messaging/blocks` (P-02, DN-4.1) : blocage individuel
 *    par utilisateur, distinct du blocage global de modération (`BLOCKED`) ;
 *  - `POST /messaging/conversations/:id/archive` (permission `messages.write`) :
 *    la discussion passe à `ARCHIVED` pour TOUS les participants, aucun message
 *    ne peut plus y être envoyé (409), et aucune route ne la rouvre ;
 *  - `BLOCKED` : posé par la modération (`messages.moderate`), même effet.
 */

/** Longueur maximale de la précision (contrat serveur `details`). */
export const PRECISION_MAX = 1500;
/** « Autre motif » : précision d'au moins 5 caractères (règle AG-02 conservée). */
export const PRECISION_AUTRE_MIN = 5;

/** R-3 — six motifs normalisés, dans l'ordre du formulaire (FAKE_PROFILE exclu, QC-7). */
export type CodeMotif = 'SPAM' | 'HARASSMENT' | 'FRAUD' | 'INAPPROPRIATE_CONTENT' | 'FALSE_INFORMATION' | 'OTHER';

export const MOTIFS_SIGNALEMENT: ReadonlyArray<{ code: CodeMotif; fr: string; en: string }> = [
  { code: 'SPAM', fr: 'Spam ou publicité', en: 'Spam or advertising' },
  { code: 'HARASSMENT', fr: 'Harcèlement ou propos injurieux', en: 'Harassment or abuse' },
  { code: 'FRAUD', fr: 'Fraude ou arnaque', en: 'Fraud or scam' },
  { code: 'INAPPROPRIATE_CONTENT', fr: 'Contenu inapproprié', en: 'Inappropriate content' },
  { code: 'FALSE_INFORMATION', fr: 'Fausse information', en: 'False information' },
  { code: 'OTHER', fr: 'Autre motif', en: 'Other reason' },
];

/**
 * Corps envoyé au serveur : `{ reason, details? }`. `null` si l'envoi doit
 * rester impossible (code inconnu, ou « Autre motif » sans précision).
 */
export function construireSignalement(code: CodeMotif, precision = ''): { reason: CodeMotif; details?: string } | null {
  if (!MOTIFS_SIGNALEMENT.some((m) => m.code === code)) return null;
  const detail = precision.trim().replace(/\s+/g, ' ').slice(0, PRECISION_MAX);
  if (code === 'OTHER' && detail.length < PRECISION_AUTRE_MIN) return null;
  return detail ? { reason: code, details: detail } : { reason: code };
}

/** On ne signale (ni ne bloque) que le message d'un autre, déjà connu du serveur. */
export function peutSignaler(message: { senderId?: string | null; serverId?: string | null }, moi: string | null | undefined): boolean {
  return Boolean(message.serverId) && Boolean(moi) && message.senderId !== moi;
}

/** P-02 — on ne bloque qu'un autre utilisateur identifié (DC-A1 : par `senderId`). */
export function peutBloquer(senderId: string | null | undefined, moi: string | null | undefined): boolean {
  return Boolean(senderId) && Boolean(moi) && senderId !== moi;
}

/**
 * DN-9 (P02-I-6) — prénom et nom au maximum ; sinon un libellé neutre.
 * Aucune autre donnée (e-mail, téléphone, organisation) n'est affichée.
 */
export function nomBloque(item: { firstName?: string | null; lastName?: string | null }, libelleNeutre: string): string {
  const nom = [item.firstName, item.lastName].map((p) => (p ?? '').trim()).filter(Boolean).join(' ');
  return nom || libelleNeutre;
}

/**
 * DN-8 — libellés vus par le déclarant : Reçu, En cours d'examen, Signalement
 * traité, Signalement rejeté. Une transmission à un administrateur (ESCALATED)
 * reste « En cours d'examen » pour le déclarant (DC-B6 : aucun détail interne).
 */
export function libelleStatutDeclarant(status: string, fr: boolean): string {
  switch (status) {
    case 'OPEN':
      return fr ? 'Reçu' : 'Received';
    case 'REVIEWING':
    case 'ESCALATED':
      return fr ? 'En cours d’examen' : 'Under review';
    case 'RESOLVED':
      return fr ? 'Signalement traité' : 'Report handled';
    case 'REJECTED':
      return fr ? 'Signalement rejeté' : 'Report rejected';
    default:
      return fr ? 'Reçu' : 'Received';
  }
}

/** § 4.6 — seuils de la file de modération (contrôlés aussi par le serveur). */
export const DECISION_MIN = 3;
export const JUSTIFICATION_MIN = 10;
/** D-3 — seuls ADMIN et SUPER_ADMIN reprennent ou clôturent un dossier transmis. */
export const ROLES_CLOTURE_ESCALADE: ReadonlyArray<string> = ['ADMIN', 'SUPER_ADMIN'];

export type ActionModeration = 'REVIEWING' | 'RESOLVED' | 'REJECTED' | 'ESCALATED';

/**
 * Actions proposées par la file selon le statut et les rôles (§ 4.6, QC-5) :
 * le serveur reste juge ; l'écran ne propose que ce qu'il acceptera.
 */
export function actionsPossibles(status: string, roles: ReadonlyArray<string>): ActionModeration[] {
  const admin = roles.some((r) => ROLES_CLOTURE_ESCALADE.includes(r));
  if (status === 'OPEN') return ['REVIEWING'];
  if (status === 'REVIEWING') return ['REVIEWING', 'RESOLVED', 'REJECTED', 'ESCALATED'];
  if (status === 'ESCALATED') return admin ? ['REVIEWING', 'RESOLVED', 'REJECTED'] : [];
  return [];
}

/** Condition de saisie d'une action (décision ou justification). */
export function exigence(status: string, action: ActionModeration): 'decision' | 'justification' | null {
  if (action === 'RESOLVED' || action === 'REJECTED') return 'decision';
  if (action === 'ESCALATED') return 'justification';
  if (action === 'REVIEWING' && status === 'ESCALATED') return 'justification';
  return null;
}

/** Seule une discussion ouverte accepte de nouveaux messages. */
export const discussionOuverte = (status: string | null | undefined): boolean => !status || status === 'OPEN';

/** Libellé de l'état d'une discussion fermée (bannière à la place de la saisie). */
export function libelleDiscussionFermee(status: string | null | undefined, fr: boolean): string | null {
  if (discussionOuverte(status)) return null;
  if (status === 'BLOCKED') {
    return fr
      ? 'Discussion bloquée par la modération : plus aucun message ne peut y être envoyé.'
      : 'Conversation blocked by moderation: no more messages can be sent.';
  }
  return fr
    ? 'Discussion archivée : plus aucun message ne peut y être envoyé.'
    : 'Conversation archived: no more messages can be sent.';
}
