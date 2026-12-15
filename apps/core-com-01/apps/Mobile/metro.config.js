const { getDefaultConfig } = require('expo/metro-config');

/**
 * Configuration Metro.
 *
 * Sans ce fichier, Expo démarre Metro avec une configuration vide : le
 * transformeur n'est jamais instancié et le bundle échoue dès
 * `expo-router/entry.js` (« Cannot read properties of undefined
 * (reading 'transformFile') »). `getDefaultConfig` apporte le résolveur
 * d'Expo (extensions `.web`/`.native`, assets, Babel) et les `watchFolders`
 * nécessaires au alias `@/*` déclaré dans `tsconfig.json`.
 */
const config = getDefaultConfig(__dirname);

/*
 * Moteur hors ligne UNIQUE de CORE-MESH : `@agrikonnect/offline-core` vit dans
 * le dépôt unifié (packages/offline-core), hors du dossier de l'application.
 * Il est installé par lien (`file:`) ; Metro doit surveiller son dossier réel
 * et résoudre ses imports depuis les node_modules de l'application.
 */
const path = require('node:path');
const coeurHorsLigne = path.resolve(__dirname, '../../../../packages/offline-core');
config.watchFolders = [...(config.watchFolders ?? []), coeurHorsLigne];
config.resolver.nodeModulesPaths = [...(config.resolver.nodeModulesPaths ?? []), path.resolve(__dirname, 'node_modules')];
config.resolver.unstable_enableSymlinks = true;

module.exports = config;
