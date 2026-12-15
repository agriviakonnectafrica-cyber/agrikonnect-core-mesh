/**
 * Préférences de visibilité du profil de communication, lues par la
 * messagerie (accusés de lecture) et le temps réel (« vu à »). Module sans
 * dépendance vers les services pour éviter tout import circulaire.
 */
import { prisma } from '../../config/prisma.js';

/**
 * Accusés de lecture désactivés (réciprocité façon messagerie grand public) :
 * renvoie l'ensemble des utilisateurs, parmi `userIds`, dont la lecture ne
 * doit pas être montrée. Table absente ou illisible : ensemble vide.
 */
export const accusesMasques = async (userIds) => {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return new Set();
  try {
    const lignes = await prisma.commProfile.findMany({ where: { userId: { in: ids }, readReceipts: false }, select: { userId: true } });
    return new Set(lignes.map((l) => l.userId));
  } catch {
    return new Set();
  }
};

/** Visibilité « vu à » d'un ensemble d'utilisateurs (défaut CONTACTS). */
export const visibiliteDerniereVue = async (userIds) => {
  const ids = [...new Set(userIds.filter(Boolean))];
  const resultat = new Map();
  if (!ids.length) return resultat;
  try {
    const lignes = await prisma.commProfile.findMany({ where: { userId: { in: ids } }, select: { userId: true, lastSeenVisibility: true } });
    for (const l of lignes) resultat.set(l.userId, l.lastSeenVisibility);
  } catch {
    /* défaut CONTACTS */
  }
  return resultat;
};
