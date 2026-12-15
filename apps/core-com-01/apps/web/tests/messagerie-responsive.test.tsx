import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/services/realtime', () => ({ realtime: { disconnect: vi.fn(), connect: vi.fn() } }));
vi.mock('@/features/calls/realtime', () => ({ deconnecterTempsReel: vi.fn(), connecterTempsReel: vi.fn() }));
vi.mock('@/features/calls/CallButton', () => ({ CallButton: () => null }));
vi.mock('@/services/endpoints', () => ({
  authApi: {},
  messagingApi: { conversations: vi.fn(), contacts: vi.fn(), callsHistory: vi.fn(), messages: vi.fn(), reportMessage: vi.fn(), archive: vi.fn() },
  blocksApi: { list: vi.fn(), block: vi.fn(), unblock: vi.fn() },
}));

import AppMessages from '@/pages/app/Messages';
import { messagingApi } from '@/services/endpoints';
import { useAuthStore } from '@/store/auth';

/**
 * Responsive de la messagerie Web : téléphone (< 768 px) = une seule colonne,
 * liste OU discussion avec retour ; ordinateur (≥ 1024 px) = deux colonnes
 * inchangées. Les largeurs réelles (320 à 1440 px) sont vérifiées dans un
 * navigateur ; ce test fige la logique d'affichage.
 */

const conv = (id: string, title: string) => ({ id, subjectType: 'DIRECT', title, status: 'OPEN', updatedAt: '2026-12-01T10:00:00.000Z', participants: [] });
const longMot = 'x'.repeat(300);

function simulerLargeur(px: number) {
  window.matchMedia = ((query: string) => {
    const min = Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0);
    return { matches: px >= min, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false };
  }) as unknown as typeof window.matchMedia;
}

// Comme App.tsx : `/app/messages/:id` est un AUTRE élément de route (AppConversation,
// chargé à la demande), donc la page est remontée à chaque ouverture / retour.
function AppConversation() {
  return <AppMessages />;
}

function rendre(chemin: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[chemin]}>
        <Routes>
          <Route path="/app/messages" element={<AppMessages />} />
          <Route path="/app/messages/:id" element={<AppConversation />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const origine = window.matchMedia;
beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ status: 'authenticated', user: { id: 'u_moi' } as never, permissions: ['messages.read', 'messages.write'] });
  vi.mocked(messagingApi.conversations).mockResolvedValue({ data: { items: [conv('conv_1', 'Coopérative Kivu'), conv('conv_2', 'Ben Mukendi')] } } as never);
  vi.mocked(messagingApi.contacts).mockResolvedValue({ data: { items: [] } } as never);
  vi.mocked(messagingApi.callsHistory).mockResolvedValue({ data: { items: [] } } as never);
  vi.mocked(messagingApi.messages).mockResolvedValue({ data: { conversation: { id: 'conv_1' }, messages: [
    { id: 'm1', senderId: 'u_autre', body: `Lien : ${longMot}`, attachments: [], createdAt: '2026-12-01T09:00:00.000Z' },
  ] } } as never);
});
afterEach(() => {
  cleanup();
  window.matchMedia = origine;
});

describe('Messagerie Web — responsive', { timeout: 15_000 }, () => {
  it('téléphone (360 px) : discussion seule, bouton retour, puis retour à la liste', async () => {
    simulerLargeur(360);
    rendre('/app/messages/conv_1');
    expect(await screen.findByText(`Lien : ${longMot}`)).toBeInTheDocument();
    const grille = screen.getByTestId('messagerie-grille');
    expect(grille.style.gridTemplateColumns).toBe('minmax(0, 1fr)');
    // La liste est masquée pendant la discussion.
    expect(screen.getByText('Ben Mukendi').closest('[style*="display: none"]')).not.toBeNull();
    // Les messages longs passent à la ligne au lieu de déborder.
    expect(screen.getByText(`Lien : ${longMot}`).style.overflowWrap).toBe('anywhere');

    fireEvent.click(screen.getByRole('button', { name: 'Retour aux discussions' }));
    expect(await screen.findByText('Sélectionnez une discussion').then((el) => el.closest('[style*="display: none"]'))).not.toBeNull();
    expect(screen.getByText('Ben Mukendi').closest('[style*="display: none"]')).toBeNull();
  });

  it('téléphone : actions des bulles avec une cible tactile d’au moins 32 px', async () => {
    simulerLargeur(320);
    rendre('/app/messages/conv_1');
    await screen.findByText(`Lien : ${longMot}`);
    for (const nom of ['Répondre', 'Bloquer l’expéditeur']) {
      expect(screen.getByRole('button', { name: nom }).style.minHeight).toBe('32px');
    }
  });

  it('ordinateur (1280 px) : deux colonnes, liste et discussion visibles, aucun bouton retour', async () => {
    simulerLargeur(1280);
    rendre('/app/messages/conv_1');
    await screen.findByText(`Lien : ${longMot}`);
    expect(screen.getByTestId('messagerie-grille').style.gridTemplateColumns).toBe('minmax(300px, 360px) minmax(0, 1fr)');
    expect(screen.getByText('Ben Mukendi').closest('[style*="display: none"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retour aux discussions' })).toBeNull();
  });

  it('recherche (comme Mobile) : filtre la liste, « Aucun résultat », effacer, puis ouverture et retour sur téléphone', async () => {
    simulerLargeur(375);
    rendre('/app/messages');
    await screen.findByText('Ben Mukendi');
    const champ = screen.getByRole('searchbox', { name: 'Rechercher une discussion' });
    fireEvent.change(champ, { target: { value: '  BEN ' } });
    expect(screen.queryByText('Coopérative Kivu')).toBeNull();
    expect(screen.getByText('Ben Mukendi')).toBeInTheDocument();

    fireEvent.change(champ, { target: { value: 'zzz' } });
    expect(screen.getByText('Aucun résultat')).toBeInTheDocument();
    expect(screen.getByText('Aucune discussion ne correspond à « zzz ».')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Effacer' }));
    expect(screen.getByText('Coopérative Kivu')).toBeInTheDocument();

    // Ouvrir une discussion trouvée par la recherche, puis revenir à la liste filtrée.
    fireEvent.change(champ, { target: { value: 'kivu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Coopérative Kivu' }));
    expect(await screen.findByText(`Lien : ${longMot}`)).toBeInTheDocument();
    expect(screen.getAllByTestId('separateur-jour').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Retour aux discussions' }));
    expect(screen.getByRole('searchbox', { name: 'Rechercher une discussion' })).toHaveValue('kivu');
    expect(screen.getByText('Coopérative Kivu').closest('[style*="display: none"]')).toBeNull();
    expect(screen.queryByText('Ben Mukendi')).toBeNull();
  });

  it('retour à la liste (comme Mobile) : l’onglet Groupes est conservé après l’ouverture d’un groupe', async () => {
    simulerLargeur(390);
    vi.mocked(messagingApi.conversations).mockResolvedValue({ data: { items: [conv('conv_1', 'Coopérative Kivu'), { ...conv('grp_1', 'Logistique Nord'), subjectType: 'GROUP' }] } } as never);
    rendre('/app/messages');
    await screen.findByText('Coopérative Kivu');
    fireEvent.click(screen.getByRole('tab', { name: /Groupes/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Logistique Nord' }));
    await screen.findByText(`Lien : ${longMot}`);
    fireEvent.click(screen.getByRole('button', { name: 'Retour aux discussions' }));
    expect(await screen.findByRole('tab', { name: /Groupes/, selected: true })).toBeInTheDocument();
    expect(screen.getByText('Logistique Nord').closest('[style*="display: none"]')).toBeNull();
    expect(screen.queryByText('Coopérative Kivu')).toBeNull();
  });
});
