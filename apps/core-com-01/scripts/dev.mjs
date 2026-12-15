#!/usr/bin/env node
/**
 * Lancement local en UNE commande : Backend + Web + Mobile (Expo).
 *
 *   npm run dev                 (depuis la racine du dépôt)
 *   npm run dev -- --sans-mobile
 *   npm run dev -- --sans-web
 *
 * Aucune dépendance ajoutée : trois processus enfants, sorties préfixées,
 * arrêt de tous au premier Ctrl+C ou à la sortie de l'un d'eux. Les secrets
 * restent dans backend/.env, apps/web/.env, apps/Mobile/.env (jamais lus ici).
 * Pré-requis : `npm install` dans backend/, apps/web/ et apps/Mobile/.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const racine = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));

const services = [
  { nom: 'backend', couleur: 32, dossier: 'backend', commande: ['npm', 'start'] },
  !args.has('--sans-web') && { nom: 'web    ', couleur: 36, dossier: 'apps/web', commande: ['npm', 'run', 'dev', '--', '--host'] },
  !args.has('--sans-mobile') && { nom: 'mobile ', couleur: 35, dossier: 'apps/Mobile', commande: ['npx', 'expo', 'start', '--lan'] },
].filter(Boolean);

for (const s of services) {
  if (!existsSync(path.join(racine, s.dossier, 'node_modules'))) {
    console.error(`✖ ${s.dossier}/node_modules absent : lance d'abord « npm install » dans ${s.dossier}.`);
    process.exit(1);
  }
}

const enfants = [];
let arret = false;
const arreterTout = (code = 0) => {
  if (arret) return;
  arret = true;
  for (const e of enfants) if (e.exitCode === null) e.kill('SIGINT');
  setTimeout(() => process.exit(code), 1500).unref();
};

for (const s of services) {
  const prefixe = `\x1b[${s.couleur}m[${s.nom}]\x1b[0m `;
  const enfant = spawn(s.commande[0], s.commande.slice(1), {
    cwd: path.join(racine, s.dossier),
    shell: process.platform === 'win32',
    env: { ...process.env, FORCE_COLOR: '1' },
    stdio: ['inherit', 'pipe', 'pipe'],
  });
  const relayer = (flux, sortie) => {
    let reste = '';
    flux.on('data', (morceau) => {
      const lignes = (reste + morceau.toString()).split(/\r?\n/);
      reste = lignes.pop();
      for (const ligne of lignes) sortie.write(`${prefixe}${ligne}\n`);
    });
  };
  relayer(enfant.stdout, process.stdout);
  relayer(enfant.stderr, process.stderr);
  enfant.on('exit', (code) => {
    console.log(`${prefixe}arrêté (code ${code ?? 0})`);
    arreterTout(code ?? 0);
  });
  enfants.push(enfant);
}

process.on('SIGINT', () => arreterTout(0));
process.on('SIGTERM', () => arreterTout(0));
console.log(`Démarrage : ${services.map((s) => s.nom.trim()).join(' + ')} — Ctrl+C pour tout arrêter.`);
