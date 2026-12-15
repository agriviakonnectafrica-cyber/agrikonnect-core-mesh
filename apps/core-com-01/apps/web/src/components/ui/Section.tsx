import type { HTMLAttributes, ReactNode } from 'react';

import { LAYOUT } from '@/theme';
import { useReveal } from '@/hooks/useReveal';

/**
 * Espacement vertical compact des pages publiques (mission de finition V1,
 * 2026-12-02) : 28 à 44 px selon la largeur, au lieu de 64 px, pour éviter les
 * grands vides entre sections consécutives. Les espaces connectés gardent le
 * remplissage par défaut.
 */
export const ESPACEMENT_SECTION_DENSE = 'clamp(28px, 4vw, 44px) clamp(16px, 4vw, 24px)';

export interface SectionProps extends Omit<HTMLAttributes<HTMLElement>, 'children'> {
  children: ReactNode;
  bare?: boolean;
  /** Remplissage vertical compact (pages publiques). */
  dense?: boolean;
  contentStyle?: React.CSSProperties;
  reveal?: boolean;
}

export function Section({ children, bare = false, dense = false, contentStyle, reveal = true, style, className = '', ...props }: SectionProps) {
  const [revealRef, visible] = useReveal<HTMLElement>();

  return (
    <section
      ref={reveal ? revealRef : undefined}
      className={`${reveal ? `reveal ${visible ? 'is-visible' : ''}` : ''} ${className}`.trim() || undefined}
      style={{
        padding: bare ? 0 : dense ? ESPACEMENT_SECTION_DENSE : '64px 24px',
        ...style,
      }}
      {...props}
    >
      <div
        style={{
          maxWidth: LAYOUT.maxContentWidth,
          margin: '0 auto',
          ...contentStyle,
        }}
      >
        {children}
      </div>
    </section>
  );
}
