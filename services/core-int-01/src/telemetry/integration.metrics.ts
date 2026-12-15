/**
 * Compteurs métier CORE-INT-01 exposés sur `/metrics`.
 *
 * Aucune étiquette ne porte de donnée métier : ni identifiant d'exécution, ni
 * référence de connecteur, ni message d'erreur. Seules des dimensions FERMÉES
 * (état, catégorie) sont utilisées.
 *
 * Les séries sont INITIALISÉES à zéro au démarrage (leçon du Lot 7) : un
 * tableau de bord ne doit pas confondre absence d'activité et panne
 * d'instrumentation.
 */
import { Injectable, OnModuleInit } from '@nestjs/common';
import { metrics } from '@agrikonnect/core-common';

const EXECUTIONS = 'core_int_01_executions_total';
const EXECUTIONS_HELP = 'Executions d integration ventilees par etat.';
const EXECUTION_OUTCOMES = 'core_int_01_execution_outcomes_total';
const OUTCOMES_HELP = 'Issues d execution (succes, partiel, echec, annulation).';
const RETRIES = 'core_int_01_execution_retries_total';
const RETRIES_HELP = 'Reprises planifiees ou epuisees.';
const ERRORS = 'core_int_01_integration_errors_total';
const ERRORS_HELP = 'Erreurs d integration enregistrees par categorie.';
const OPERATIONS = 'core_int_01_operations_total';
const OPERATIONS_HELP = 'Operations REST traitees par ressource et resultat.';

@Injectable()
export class IntegrationMetrics implements OnModuleInit {
  onModuleInit(): void {
    metrics.counter(EXECUTIONS, EXECUTIONS_HELP, { status: 'NONE' }, 0);
    metrics.counter(EXECUTION_OUTCOMES, OUTCOMES_HELP, { outcome: 'NONE' }, 0);
    metrics.counter(RETRIES, RETRIES_HELP, { decision: 'NONE' }, 0);
    metrics.counter(ERRORS, ERRORS_HELP, { category: 'NONE' }, 0);
    metrics.counter(OPERATIONS, OPERATIONS_HELP, { resource: 'NONE', result: 'NONE' }, 0);
  }

  executionQueued(): void {
    metrics.counter(EXECUTIONS, EXECUTIONS_HELP, { status: 'QUEUED' });
  }

  executionTransition(status: string): void {
    metrics.counter(EXECUTIONS, EXECUTIONS_HELP, { status });
    if (['SUCCEEDED', 'PARTIALLY_SUCCEEDED', 'FAILED', 'CANCELLED'].includes(status)) {
      metrics.counter(EXECUTION_OUTCOMES, OUTCOMES_HELP, { outcome: status });
    }
  }

  retry(kind: 'RETRY' | 'DEAD_LETTER'): void {
    metrics.counter(RETRIES, RETRIES_HELP, { decision: kind });
  }

  error(category: string): void {
    metrics.counter(ERRORS, ERRORS_HELP, { category });
  }

  operation(resource: string, result: 'SUCCESS' | 'FAILURE'): void {
    metrics.counter(OPERATIONS, OPERATIONS_HELP, { resource, result });
  }
}
