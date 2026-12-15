/**
 * Client Prisma périmé : détection au démarrage.
 *
 * Constat en production (Render) : `TypeError: Cannot read properties of
 * undefined (reading 'findMany')` sur la messagerie — le client Prisma déployé
 * avait été généré AVANT le modèle `UserBlock` (P-02), donc `prisma.userBlock`
 * n'existait pas. Désormais `postinstall: prisma generate` régénère le client à
 * chaque installation ; ce contrôle signale, en plus, tout modèle du schéma
 * absent du client chargé.
 */

/** Modèles déclarés dans `schema.prisma`. */
export const modelesDuSchema = (schemaTexte) =>
  [...String(schemaTexte ?? '').matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]);

/** Modèles du schéma absents du client généré (`Prisma.ModelName`). */
export const modelesAbsentsDuClient = (schemaTexte, modelNames) => {
  const presents = new Set(Object.values(modelNames ?? {}));
  return modelesDuSchema(schemaTexte).filter((nom) => !presents.has(nom));
};
