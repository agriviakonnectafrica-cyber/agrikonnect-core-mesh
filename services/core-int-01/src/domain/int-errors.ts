/**
 * Erreurs métier CORE-INT-01 et enveloppe D08.
 *
 * Le socle (`@agrikonnect/core-common`) fournit `d08Error` et le filtre
 * global. Ce module fixe le VOCABULAIRE d'erreurs du service — codes et
 * statuts — pour que l'API et les tests partagent une seule source.
 */
import { d08Error } from '@agrikonnect/core-common';

/** Codes d'erreur du service (stables, documentés aux tests de contrat). */
export const INT_ERROR_CODES = {
  // 400
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  ILLEGAL_DIRECTION: 'ILLEGAL_DIRECTION',
  ILLEGAL_DEFINITION_STATUS: 'ILLEGAL_DEFINITION_STATUS',
  INVALID_TRANSFORMATION_RULES: 'INVALID_TRANSFORMATION_RULES',
  INVALID_RESULT_SUMMARY: 'INVALID_RESULT_SUMMARY',
  INLINE_SECRET_FORBIDDEN: 'INLINE_SECRET_FORBIDDEN',
  // 404
  INTEGRATION_DEFINITION_NOT_FOUND: 'INTEGRATION_DEFINITION_NOT_FOUND',
  CONNECTOR_CONFIGURATION_NOT_FOUND: 'CONNECTOR_CONFIGURATION_NOT_FOUND',
  TRANSFORMATION_DEFINITION_NOT_FOUND: 'TRANSFORMATION_DEFINITION_NOT_FOUND',
  INTEGRATION_EXECUTION_NOT_FOUND: 'INTEGRATION_EXECUTION_NOT_FOUND',
  INTEGRATION_ERROR_NOT_FOUND: 'INTEGRATION_ERROR_NOT_FOUND',
  // 409
  ILLEGAL_TRANSITION: 'ILLEGAL_TRANSITION',
  DUPLICATE_INTEGRATION_CODE: 'DUPLICATE_INTEGRATION_CODE',
  DUPLICATE_CONFIGURATION_VERSION: 'DUPLICATE_CONFIGURATION_VERSION',
  DUPLICATE_EXECUTION_REFERENCE: 'DUPLICATE_EXECUTION_REFERENCE',
  DEFINITION_NOT_EXECUTABLE: 'DEFINITION_NOT_EXECUTABLE',
  TRANSFORMATION_VERSION_MISMATCH: 'TRANSFORMATION_VERSION_MISMATCH',
  CONCURRENT_EXECUTION_LIMIT: 'CONCURRENT_EXECUTION_LIMIT',
  // 422
  DEFINITION_ARCHIVED: 'DEFINITION_ARCHIVED',
  // 500
  STATE_INCONSISTENT: 'STATE_INCONSISTENT'
} as const;

export type IntErrorCode = (typeof INT_ERROR_CODES)[keyof typeof INT_ERROR_CODES];

export const notFound = {
  integration: (id: string) => d08Error(404, INT_ERROR_CODES.INTEGRATION_DEFINITION_NOT_FOUND, `Définition d'intégration introuvable : ${id}.`),
  connector: (id: string) => d08Error(404, INT_ERROR_CODES.CONNECTOR_CONFIGURATION_NOT_FOUND, `Configuration de connecteur introuvable : ${id}.`),
  transformation: (id: string) => d08Error(404, INT_ERROR_CODES.TRANSFORMATION_DEFINITION_NOT_FOUND, `Définition de transformation introuvable : ${id}.`),
  execution: (id: string) => d08Error(404, INT_ERROR_CODES.INTEGRATION_EXECUTION_NOT_FOUND, `Exécution introuvable : ${id}.`),
  error: (id: string) => d08Error(404, INT_ERROR_CODES.INTEGRATION_ERROR_NOT_FOUND, `Erreur d'intégration introuvable : ${id}.`)
};

export const conflict = {
  illegalTransition: (from: string, to: string) =>
    d08Error(409, INT_ERROR_CODES.ILLEGAL_TRANSITION, `Transition ${from} → ${to} interdite par la machine B8.`),
  duplicateIntegration: (code: string) =>
    d08Error(409, INT_ERROR_CODES.DUPLICATE_INTEGRATION_CODE, `Code d'intégration déjà utilisé : ${code}.`),
  duplicateConfigurationVersion: (code: string, version: number) =>
    d08Error(409, INT_ERROR_CODES.DUPLICATE_CONFIGURATION_VERSION, `Version de configuration déjà existante : ${code} v${version}.`),
  duplicateExecutionReference: (reference: string) =>
    d08Error(409, INT_ERROR_CODES.DUPLICATE_EXECUTION_REFERENCE, `Référence d'exécution déjà utilisée : ${reference}.`),
  notExecutable: (status: string) =>
    d08Error(409, INT_ERROR_CODES.DEFINITION_NOT_EXECUTABLE, `Définition non exécutable dans l'état ${status}.`),
  transformationMismatch: () =>
    d08Error(409, INT_ERROR_CODES.TRANSFORMATION_VERSION_MISMATCH, 'La transformation n\'appartient pas à cette définition d\'intégration.'),
  concurrentLimit: (limit: number) =>
    d08Error(409, INT_ERROR_CODES.CONCURRENT_EXECUTION_LIMIT, `Limite de ${limit} exécutions simultanées atteinte pour ce connecteur.`, true)
};

export const invalid = {
  validation: (message: string) => d08Error(400, INT_ERROR_CODES.VALIDATION_FAILED, message),
  direction: (value: string) => d08Error(400, INT_ERROR_CODES.ILLEGAL_DIRECTION, `Direction invalide : ${value}.`),
  definitionStatus: (value: string) => d08Error(400, INT_ERROR_CODES.ILLEGAL_DEFINITION_STATUS, `Statut de définition invalide : ${value}.`),
  transformationRules: (message: string) => d08Error(400, INT_ERROR_CODES.INVALID_TRANSFORMATION_RULES, message),
  resultSummary: (message: string) => d08Error(400, INT_ERROR_CODES.INVALID_RESULT_SUMMARY, message),
  inlineSecret: (field: string) =>
    d08Error(400, INT_ERROR_CODES.INLINE_SECRET_FORBIDDEN, `Secret en clair interdit dans ${field} : utiliser une référence Vault.`)
};

export const unprocessable = {
  archived: () => d08Error(422, INT_ERROR_CODES.DEFINITION_ARCHIVED, 'Une définition archivée ne peut plus être modifiée ni exécutée.')
};
