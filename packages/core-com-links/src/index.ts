/**
 * @agrikonnect/core-com-links : liens serveur de COMP-05 (CORE-COM-01).
 *  - audit signé HMAC vers COMP-01 (CORE-OBS-01), avec sourceBloc / sourceVersion ;
 *  - secrets d'exécution lus dans Vault KV v2 ;
 *  - origine (Bloc, version) des appels, validée par la topologie CORE-MESH.
 */
import 'reflect-metadata';

export * from './origine';
export * from './audit';
export * from './secrets';
export * from './module';
