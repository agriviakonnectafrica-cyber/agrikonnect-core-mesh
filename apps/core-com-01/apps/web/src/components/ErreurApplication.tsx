/**
 * Écran d'erreur global (repli de `Sentry.ErrorBoundary`) — aux couleurs
 * AGRIKONNECT AFRICA (vert forêt, tons terre). Affiché si un composant plante
 * au rendu ; l'erreur est transmise à Sentry quand la supervision est active.
 *
 * Volontairement autonome (styles en ligne, aucun fournisseur requis) : il
 * doit s'afficher même si le plantage vient d'un fournisseur de contexte.
 */
interface ErreurApplicationProps {
  resetError: () => void;
}

export function ErreurApplication({ resetError }: ErreurApplicationProps) {
  return (
    <main
      role="alert"
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        background: 'var(--terre-50, #f7efe5)',
        fontFamily: 'inherit',
      }}
    >
      <section
        style={{
          maxWidth: 480,
          width: '100%',
          background: '#ffffff',
          borderRadius: 16,
          borderTop: '6px solid var(--forest-green, #124c34)',
          boxShadow: '0 12px 32px rgba(18, 76, 52, 0.12)',
          padding: 32,
          textAlign: 'center',
        }}
      >
        <p style={{ margin: 0, fontSize: 13, letterSpacing: 2, fontWeight: 700, color: 'var(--terre-700, #8a5b22)' }}>
          AGRIKONNECT AFRICA
        </p>
        <h1 style={{ margin: '12px 0 8px', fontSize: 22, color: 'var(--forest-green, #124c34)' }}>
          Une erreur inattendue est survenue
        </h1>
        <p style={{ margin: 0, color: '#3d3d3d', lineHeight: 1.5 }}>
          L’incident a été signalé à l’équipe technique. Vous pouvez réessayer ou revenir à l’accueil.
        </p>
        <p lang="en" style={{ margin: '8px 0 0', color: '#6b6b6b', fontSize: 14 }}>
          An unexpected error occurred. You can try again or go back home.
        </p>
        <div style={{ display: 'flex', gap: 12, justifyContent: 'center', marginTop: 24, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={resetError}
            style={{
              background: 'var(--forest-green, #124c34)',
              color: '#ffffff',
              border: 'none',
              borderRadius: 10,
              padding: '10px 20px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Réessayer
          </button>
          <a
            href="/"
            style={{
              border: '1px solid var(--terre-700, #8a5b22)',
              color: 'var(--terre-700, #8a5b22)',
              borderRadius: 10,
              padding: '10px 20px',
              fontWeight: 600,
              textDecoration: 'none',
            }}
          >
            Retour à l’accueil
          </a>
        </div>
      </section>
    </main>
  );
}
