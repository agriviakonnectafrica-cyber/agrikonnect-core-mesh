/**
 * Q2-C (fondateur, 2026-12-17) — SMS sortants de COMP-05 vers COMP-06
 * (CORE-INT-01), exécution d'intégration `SMS_OUTBOUND`.
 *
 * Contrat : `contracts/CORE-COM-ADD-02/schemas/outbound-sms-request.v1.schema.json`
 * (D-ADD02-02). Le corps ne porte JAMAIS de numéro ni de texte libre : un
 * destinataire OPAQUE (`recipientRef`, résolu par CORE-INT-01) et un modèle
 * versionné aux paramètres bornés. Clé d'idempotence = `requestId`.
 *
 * Transport : NON DÉFINI à ce jour. L'enveloppe scellée
 * `IntegrationExecutionCreate` de `core-int-01.openapi.yaml`
 * (`additionalProperties: false`) n'a aucun champ pour ce corps : aucune
 * enveloppe HTTP n'est inventée ici. Le port d'émission par défaut REFUSE
 * (503 `COMP06_TRANSPORT_UNDEFINED`) ; les tests injectent un puits.
 * Arbitrage ouvert dans le suivi V1-COREMESH.
 *
 * Aucun flux métier ne déclenche encore ce port (pas de SMS de COMP-05 en V1).
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { ApiError } from '../shared/errors/ApiError.js';
import { logger } from '../shared/http/logger.js';

/** UUID au format exact du contrat (versions 1 à 8, minuscules). */
const UUID_CONTRAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Miroir zod du JSON Schema 2020-12 (mêmes champs, mêmes motifs, objet fermé).
 * Toute divergence est détectée par `tests/smsSortantContrat.test.mjs`, qui
 * rejoue l'exemple et les cas négatifs publiés avec le contrat.
 */
export const demandeSmsSortantSchema = z.object({
  integrationType: z.literal('SMS_OUTBOUND'),
  requestId: z.string().regex(UUID_CONTRAT),
  sourceService: z.literal('CORE-COM-01'),
  organizationId: z.string().regex(UUID_CONTRAT),
  recipientRef: z.string().regex(/^usr_[A-Za-z0-9]{8,64}$/),
  templateCode: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/),
  templateVersion: z.number().int().min(1),
  locale: z.enum(['fr', 'en']),
  parameters: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/), z.string().max(64))
    .refine((p) => Object.keys(p).length <= 10, { message: '10 paramètres au plus' })
    .optional(),
  notBefore: z.string().datetime({ offset: true }).optional(),
}).strict();

/** Code de refus tant que le transport vers COMP-06 n'est pas contractualisé. */
export const CODE_TRANSPORT_INDEFINI = 'COMP06_TRANSPORT_UNDEFINED';

/**
 * Construit une demande conforme (type, service source et `requestId` posés
 * ici). Lève 422 si un champ sort du contrat (numéro, texte libre…).
 */
export const construireDemandeSmsSortant = (champs) => {
  const demande = {
    integrationType: 'SMS_OUTBOUND',
    sourceService: 'CORE-COM-01',
    requestId: champs?.requestId ?? randomUUID(),
    ...champs,
  };
  const r = demandeSmsSortantSchema.safeParse(demande);
  if (!r.success) {
    // Champs fautifs seulement, jamais leurs valeurs (elles peuvent être un numéro).
    throw new ApiError(422, 'Demande SMS_OUTBOUND hors contrat', {
      code: 'SMS_OUTBOUND_INVALID',
      errors: r.error.issues.map((i) => ({ field: i.path.join('.') || null, code: i.code })),
    });
  }
  return r.data;
};

/** Émetteur par défaut : refuse (transport COMP-06 non contractualisé). */
const emetteurIndefini = async () => {
  throw new ApiError(503, 'Transport vers COMP-06 non défini', { code: CODE_TRANSPORT_INDEFINI });
};

/**
 * Port d'émission. `emettre(demande, { idempotencyKey })` est injecté (puits de
 * test aujourd'hui ; client COMP-06 quand le contrat d'enveloppe existera).
 * Journal : modèle, version et requestId seulement (ni destinataire, ni paramètres).
 */
export const creerPortSmsSortant = ({ emettre = emetteurIndefini } = {}) => Object.freeze({
  envoyer: async (champs) => {
    const demande = construireDemandeSmsSortant(champs);
    try {
      return await emettre(demande, { idempotencyKey: demande.requestId });
    } catch (erreur) {
      logger.warn('[sms-sortant] demande non transmise', {
        evenement: 'sms_outbound.non_transmis',
        templateCode: demande.templateCode,
        templateVersion: demande.templateVersion,
        requestId: demande.requestId,
        erreur: typeof erreur?.name === 'string' ? erreur.name : 'Error',
        codeErreur: typeof erreur?.code === 'string' ? erreur.code : null,
      });
      throw erreur;
    }
  },
});
