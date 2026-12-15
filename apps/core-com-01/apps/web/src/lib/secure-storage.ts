/**
 * Préférences NON sensibles du navigateur (langue d'interface), persistées
 * d'une visite à l'autre.
 *
 * Audit WM-M1 — ce module ne porte AUCUN jeton : sur le web, ni
 * `sessionStorage` ni `localStorage` ne sont chiffrés. Les jetons, la preuve
 * MFA et le profil sont tenus par `services/session.ts`, en `sessionStorage`
 * seul (durée de l'onglet).
 */

export const STORAGE_KEYS = {
  locale: 'agrikonnect.locale',
} as const;

function read(key: string): string | null {
  try {
    return sessionStorage.getItem(key) ?? localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
    localStorage.setItem(key, value);
  } catch {
    // quota dépassé ou stockage désactivé
  }
}

function remove(key: string): void {
  try {
    sessionStorage.removeItem(key);
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export const secureStorage = {
  async get(key: string): Promise<string | null> {
    return read(key);
  },
  async set(key: string, value: string): Promise<void> {
    write(key, value);
  },
  async remove(key: string): Promise<void> {
    remove(key);
  },
};
