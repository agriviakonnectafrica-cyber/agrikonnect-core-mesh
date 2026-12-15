/**
 * Coupe-circuit (« circuit breaker ») à trois états.
 *
 *   FERME ──(N échecs consécutifs)──▶ OUVERT ──(délai écoulé)──▶ SEMI_OUVERT
 *     ▲                                  ▲                            │
 *     └────────────(succès)──────────────┼────────────────────────────┤
 *                                        └──────────(échec)───────────┘
 *
 * Pourquoi : quand CORE-MESH est en panne, continuer à l'appeler ralentit
 * chaque version (délais cumulés) et aggrave la panne. Le circuit ouvert
 * répond immédiatement NON_DISPONIBLE ; un seul appel d'essai est laissé
 * passer à l'expiration du délai pour détecter le rétablissement.
 *
 * Seuls les échecs d'INDISPONIBILITÉ comptent (réseau, délai, 5xx, 429). Un
 * refus 4xx est une réponse valide du service : il ne l'ouvre jamais.
 */
export type EtatCircuit = 'FERME' | 'OUVERT' | 'SEMI_OUVERT';

export class CoupeCircuit {
  private etatCourant: EtatCircuit = 'FERME';
  private echecsConsecutifs = 0;
  private ouvertDepuis = 0;
  private essaiEnCours = false;

  constructor(
    private readonly seuilEchecs: number,
    private readonly dureeOuvertureMs: number,
    private readonly maintenant: () => number
  ) {
    if (!Number.isInteger(seuilEchecs) || seuilEchecs < 1) throw new Error('seuilEchecs doit être un entier ≥ 1.');
    if (!Number.isFinite(dureeOuvertureMs) || dureeOuvertureMs < 0) throw new Error('dureeOuvertureMs doit être ≥ 0.');
  }

  /** État observable (transition OUVERT → SEMI_OUVERT évaluée à la lecture). */
  get etat(): EtatCircuit {
    if (this.etatCourant === 'OUVERT' && this.maintenant() - this.ouvertDepuis >= this.dureeOuvertureMs) {
      this.etatCourant = 'SEMI_OUVERT';
      this.essaiEnCours = false;
    }
    return this.etatCourant;
  }

  /**
   * Autorise-t-on un appel maintenant ? En SEMI_OUVERT, un seul appel d'essai
   * à la fois : les autres sont refusés jusqu'à son verdict.
   */
  autoriser(): boolean {
    const etat = this.etat;
    if (etat === 'FERME') return true;
    if (etat === 'OUVERT') return false;
    if (this.essaiEnCours) return false;
    this.essaiEnCours = true;
    return true;
  }

  /** Succès : le circuit se referme et le compteur repart de zéro. Renvoie vrai s'il était ouvert. */
  succes(): boolean {
    const etaitOuvert = this.etatCourant !== 'FERME';
    this.etatCourant = 'FERME';
    this.echecsConsecutifs = 0;
    this.essaiEnCours = false;
    return etaitOuvert;
  }

  /** Échec d'indisponibilité. Renvoie vrai si cet échec vient d'OUVRIR le circuit. */
  echec(): boolean {
    if (this.etatCourant === 'SEMI_OUVERT') {
      // L'essai a échoué : on rouvre pour une nouvelle période complète.
      this.ouvrir();
      return true;
    }
    this.echecsConsecutifs += 1;
    if (this.etatCourant === 'FERME' && this.echecsConsecutifs >= this.seuilEchecs) {
      this.ouvrir();
      return true;
    }
    return false;
  }

  /** Libère le créneau d'essai sans verdict (ex. refus 4xx en SEMI_OUVERT = service joignable). */
  neutre(): void {
    if (this.etatCourant === 'SEMI_OUVERT') this.succes();
    else this.echecsConsecutifs = 0;
  }

  private ouvrir(): void {
    this.etatCourant = 'OUVERT';
    this.ouvertDepuis = this.maintenant();
    this.essaiEnCours = false;
  }
}
