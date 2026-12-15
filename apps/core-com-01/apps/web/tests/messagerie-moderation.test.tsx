import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/services/realtime', () => ({ realtime: { disconnect: vi.fn(), connect: vi.fn() } }));
vi.mock('@/features/calls/realtime', () => ({ deconnecterTempsReel: vi.fn(), connecterTempsReel: vi.fn() }));
vi.mock('@/features/calls/CallButton', () => ({ CallButton: () => null }));
vi.mock('@/services/endpoints', () => ({
  authApi: {},
  messagingApi: {
    conversations: vi.fn(),
    contacts: vi.fn(),
    callsHistory: vi.fn(),
    messages: vi.fn(),
    archive: vi.fn(),
  },
  blocksApi: { list: vi.fn(), block: vi.fn(), unblock: vi.fn() },
}));

import AppMessages from '@/pages/app/Messages';
import {
  actionsPossibles,
  construireSignalement,
  discussionOuverte,
  exigence,
  libelleDiscussionFermee,
  libelleStatutDeclarant,
  MOTIFS_SIGNALEMENT,
  nomBloque,
  peutBloquer,
  peutSignaler,
  PRECISION_MAX,
} from '@/features/messaging/moderation';
import { uiFr } from '@/i18n/ui.fr';
import { blocksApi, messagingApi } from '@/services/endpoints';
import { useAuthStore } from '@/store/auth';

/**
 * AG-02 (audit global V1) — la messagerie est incluse en V1 : signalement d'un
 * message et archivage de la discussion, depuis l'interface Web, sur les routes
 * serveur EXISTANTES (`POST /messaging/messages/:id/report`,
 * `POST /messaging/conversations/:id/archive`, permission `messages.write`).
 */

describe('AG-02 — règles de signalement (module partagé Web / Mobile)', () => {
  it('P-02 R-3 : exactement les six motifs normalisés (FAKE_PROFILE exclu) ; corps { reason, details? }', () => {
    expect(MOTIFS_SIGNALEMENT.map((m) => m.code)).toEqual(['SPAM', 'HARASSMENT', 'FRAUD', 'INAPPROPRIATE_CONTENT', 'FALSE_INFORMATION', 'OTHER']);
    expect(construireSignalement('SPAM')).toEqual({ reason: 'SPAM' });
    expect(construireSignalement('SPAM', '  lien   douteux ')).toEqual({ reason: 'SPAM', details: 'lien douteux' });
    expect(construireSignalement('FRAUD', 'x'.repeat(2000))!.details!.length).toBe(PRECISION_MAX);
    // Aucun ancien code ni texte libre ne peut être envoyé (D-5 / D-6).
    expect(construireSignalement('FRAUDE' as never)).toBeNull();
  });

  it('« Autre motif » exige une précision d’au moins 5 caractères', () => {
    expect(construireSignalement('OTHER')).toBeNull();
    expect(construireSignalement('OTHER', ' abc ')).toBeNull();
    expect(construireSignalement('OTHER', 'Usurpation')).toEqual({ reason: 'OTHER', details: 'Usurpation' });
  });

  it('P-02 blocage : jamais soi-même ; liste réduite au prénom et au nom (DN-9)', () => {
    expect(peutBloquer('u_autre', 'u_moi')).toBe(true);
    expect(peutBloquer('u_moi', 'u_moi')).toBe(false);
    expect(peutBloquer(null, 'u_moi')).toBe(false);
    expect(nomBloque({ firstName: ' Awa ', lastName: 'Diallo' }, 'Utilisateur')).toBe('Awa Diallo');
    expect(nomBloque({ firstName: null, lastName: '' }, 'Utilisateur')).toBe('Utilisateur');
  });

  it('DN-8 : quatre libellés déclarant ; une escalade reste « En cours d’examen »', () => {
    expect(['OPEN', 'REVIEWING', 'ESCALATED', 'RESOLVED', 'REJECTED'].map((s) => libelleStatutDeclarant(s, true))).toEqual([
      'Reçu', 'En cours d’examen', 'En cours d’examen', 'Signalement traité', 'Signalement rejeté',
    ]);
  });

  it('§ 4.6 : actions proposées par statut et rôle (QC-5, D-3) et saisies exigées', () => {
    expect(actionsPossibles('OPEN', ['MODERATOR'])).toEqual(['REVIEWING']);
    expect(actionsPossibles('REVIEWING', ['MODERATOR'])).toEqual(['REVIEWING', 'RESOLVED', 'REJECTED', 'ESCALATED']);
    expect(actionsPossibles('ESCALATED', ['MODERATOR'])).toEqual([]);
    expect(actionsPossibles('ESCALATED', ['ADMIN'])).toEqual(['REVIEWING', 'RESOLVED', 'REJECTED']);
    expect(actionsPossibles('RESOLVED', ['SUPER_ADMIN'])).toEqual([]);
    expect(exigence('REVIEWING', 'RESOLVED')).toBe('decision');
    expect(exigence('REVIEWING', 'ESCALATED')).toBe('justification');
    expect(exigence('ESCALATED', 'REVIEWING')).toBe('justification');
    expect(exigence('OPEN', 'REVIEWING')).toBeNull();
  });

  it('on ne signale que le message d’un autre, connu du serveur', () => {
    expect(peutSignaler({ senderId: 'u_autre', serverId: 'msg_1' }, 'u_moi')).toBe(true);
    expect(peutSignaler({ senderId: 'u_moi', serverId: 'msg_1' }, 'u_moi')).toBe(false);
    expect(peutSignaler({ senderId: 'u_autre', serverId: null }, 'u_moi')).toBe(false);
    expect(peutSignaler({ senderId: 'u_autre', serverId: 'msg_1' }, undefined)).toBe(false);
  });

  it('seule une discussion OPEN accepte des messages ; bannière pour ARCHIVED et BLOCKED', () => {
    expect(discussionOuverte('OPEN')).toBe(true);
    expect(discussionOuverte('ARCHIVED')).toBe(false);
    expect(discussionOuverte('BLOCKED')).toBe(false);
    expect(libelleDiscussionFermee('OPEN', true)).toBeNull();
    expect(libelleDiscussionFermee('ARCHIVED', true)).toMatch(/archivée/);
    expect(libelleDiscussionFermee('BLOCKED', false)).toMatch(/blocked by moderation/);
  });
});

const conversations = vi.mocked(messagingApi.conversations);
const messages = vi.mocked(messagingApi.messages);
const archiver = vi.mocked(messagingApi.archive);

const conv = (status = 'OPEN') => ({ id: 'conv_1', subjectType: 'DIRECT', title: 'Coopérative Kivu', status, updatedAt: '2026-12-01T10:00:00.000Z', participants: [] });
const fil = [
  { id: 'msg_autre', senderId: 'u_autre', body: 'Offre douteuse, payez d’avance', attachments: [], createdAt: '2026-12-01T09:00:00.000Z' },
  { id: 'msg_moi', senderId: 'u_moi', body: 'Bonjour', attachments: [], createdAt: '2026-12-01T09:01:00.000Z' },
];

function rendre() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/messages/conv_1']}>
        <Routes>
          <Route path="/messages/:id" element={<AppMessages />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ status: 'authenticated', user: { id: 'u_moi' } as never, permissions: ['messages.read', 'messages.write'] });
  vi.mocked(messagingApi.contacts).mockResolvedValue({ data: { items: [] } } as never);
  vi.mocked(messagingApi.callsHistory).mockResolvedValue({ data: { items: [] } } as never);
  messages.mockResolvedValue({ data: { conversation: { id: "conv_1" }, messages: fil } } as never); // forme réelle du serveur
});
afterEach(() => cleanup());

// Premier rendu de la page Messages : coûteux à froid quand toute la suite tourne en parallèle.
describe('AG-02 — interface Web', { timeout: 15_000 }, () => {
  it('P-02 blocage : action sur le message d’un autre uniquement, confirmation, puis POST /messaging/blocks', async () => {
    conversations.mockResolvedValue({ data: { items: [conv()] } } as never);
    vi.mocked(blocksApi.block).mockResolvedValue({ data: { userId: 'u_autre', blocked: true, replayed: false } } as never);
    rendre();
    await screen.findByText('Offre douteuse, payez d’avance');
    const boutons = screen.getAllByRole('button', { name: uiFr.messagerieBloquer });
    expect(boutons).toHaveLength(1);
    fireEvent.click(boutons[0]);
    expect(blocksApi.block).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: uiFr.messagerieConfirmerBlocage }));
    await waitFor(() => expect(blocksApi.block).toHaveBeenCalledWith('u_autre'));
    expect(await screen.findByText(uiFr.messagerieBlocageEffectue)).toBeInTheDocument();
  });

  it('P-02 liste des bloqués : prénom et nom ou libellé neutre, puis déblocage', async () => {
    conversations.mockResolvedValue({ data: { items: [conv()] } } as never);
    vi.mocked(blocksApi.list).mockResolvedValue({ data: { items: [
      { userId: 'u_b1', firstName: 'Awa', lastName: 'Diallo', blockedAt: '2026-12-01T00:00:00.000Z' },
      { userId: 'u_b2', firstName: null, lastName: null, blockedAt: '2026-12-01T00:00:00.000Z' },
    ] } } as never);
    vi.mocked(blocksApi.unblock).mockResolvedValue({ data: { userId: 'u_b1', blocked: false, replayed: false } } as never);
    rendre();
    fireEvent.click(await screen.findByRole('button', { name: uiFr.messagerieBloques }));
    expect(await screen.findByText('Awa Diallo')).toBeInTheDocument();
    expect(screen.getByText(uiFr.messagerieUtilisateurBloque)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: uiFr.messagerieDebloquer })[0]);
    await waitFor(() => expect(blocksApi.unblock).toHaveBeenCalledWith('u_b1'));
  });

  it('Archiver : confirmation explicite, puis POST archive sur la discussion active', async () => {
    conversations.mockResolvedValue({ data: { items: [conv()] } } as never);
    archiver.mockResolvedValue({ data: { ...conv('ARCHIVED') } } as never);
    rendre();

    fireEvent.click(await screen.findByRole('button', { name: uiFr.messagerieArchiver }));
    expect(archiver).not.toHaveBeenCalled();
    expect(screen.getByText(uiFr.messagerieArchiverConfirmation)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: uiFr.messagerieConfirmerArchivage }));
    await waitFor(() => expect(archiver).toHaveBeenCalledWith('conv_1'));
  });

  it('discussion archivée : bannière à la place de la saisie, plus d’archivage proposé', async () => {
    conversations.mockResolvedValue({ data: { items: [conv('ARCHIVED')] } } as never);
    rendre();
    expect(await screen.findByText(/Discussion archivée : plus aucun message/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: uiFr.envoyer })).toBeNull();
    expect(screen.queryByRole('button', { name: uiFr.messagerieArchiver })).toBeNull();
  });

  it('sans `messages.write` : ni signalement, ni blocage, ni archivage', async () => {
    useAuthStore.setState({ permissions: ['messages.read'] });
    conversations.mockResolvedValue({ data: { items: [conv()] } } as never);
    rendre();
    await screen.findByText('Offre douteuse, payez d’avance');
    expect(screen.queryByRole('button', { name: uiFr.messagerieSignaler })).toBeNull();
    expect(screen.queryByRole('button', { name: uiFr.messagerieBloquer })).toBeNull();
    expect(screen.queryByRole('button', { name: uiFr.messagerieArchiver })).toBeNull();
  });
});
