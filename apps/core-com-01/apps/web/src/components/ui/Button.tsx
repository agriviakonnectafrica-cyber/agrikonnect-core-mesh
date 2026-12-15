import { motion, type HTMLMotionProps } from 'framer-motion';
import type { ReactNode } from 'react';

import { COLORS, COMM, DURATION, EASE } from '@/theme';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  label: string;
  icon?: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  fullWidth?: boolean;
}

const VARIANTS: Record<ButtonVariant, { bg: string; color: string; border: string; hover: string }> = {
  /* Palette naturelle (communication) : sauge #A8C4A5 + encre (8,58:1) ; le blanc y tomberait à 1,89:1. */
  primary: { bg: COMM.action, color: COMM.surAction, border: 'transparent', hover: COMM.actionAppuyee },
  secondary: { bg: COMM.surfaceDouce, color: COMM.accent, border: 'transparent', hover: COMM.bordure },
  outline: { bg: COMM.surface, color: COMM.accent, border: COMM.bordure, hover: COMM.surfaceDouce },
  ghost: { bg: 'transparent', color: COMM.accent, border: 'transparent', hover: COMM.surfaceDouce },
  /* Refuser / raccrocher / supprimer : rose terre assourdi, jamais de rouge vif ; le libellé porte le sens. */
  danger: { bg: COMM.danger, color: COMM.surDanger, border: COMM.dangerBordure, hover: COMM.dangerBordure },
};

const SIZES: Record<ButtonSize, { height: number; padding: string; fontSize: number }> = {
  /*
   * 44 px minimum, y compris pour la petite taille (A10, §7.2). L'ancienne
   * valeur était 36 px : en dessous du seuil, les appuis à côté du bouton sont
   * fréquents, surtout au doigt. On réduit le padding et la police, pas la zone.
   */
  sm: { height: 44, padding: '0 14px', fontSize: 13 },
  md: { height: 44, padding: '0 20px', fontSize: 14 },
  lg: { height: 52, padding: '0 28px', fontSize: 16 },
};

export function Button({
  label,
  icon,
  variant = 'primary',
  size = 'md',
  loading = false,
  fullWidth = false,
  disabled,
  style: customStyle,
  onMouseEnter: onMouseEnterProp,
  onMouseLeave: onMouseLeaveProp,
  ...props
}: ButtonProps) {
  const v = VARIANTS[variant];
  const s = SIZES[size];
  const isDisabled = disabled || loading;
  const customBackground = typeof customStyle?.backgroundColor === 'string' ? customStyle.backgroundColor : undefined;

  return (
    <motion.button
      whileHover={isDisabled ? undefined : { scale: 1.02 }}
      whileTap={isDisabled ? undefined : { scale: 0.98 }}
      transition={{ duration: DURATION.fast / 1000, ease: EASE.out }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        height: s.height,
        padding: s.padding,
        fontSize: s.fontSize,
        fontWeight: 600,
        fontFamily: 'var(--font-body)',
        borderRadius: 'var(--radius-pill)',
        backgroundColor: v.bg,
        color: v.color,
        border: `1.5px solid ${v.border}`,
        cursor: isDisabled ? 'not-allowed' : 'pointer',
        opacity: isDisabled ? 0.6 : 1,
        width: fullWidth ? '100%' : 'auto',
        boxShadow: variant === 'primary' && !isDisabled ? `0 4px 12px ${COMM.ombre}` : undefined,
        transition: `background-color ${DURATION.fast}ms, box-shadow ${DURATION.fast}ms`,
        outline: 'none',
        ...customStyle,
      }}
      onMouseEnter={(e) => {
        if (!isDisabled) e.currentTarget.style.backgroundColor = customBackground ?? v.hover;
        onMouseEnterProp?.(e);
      }}
      onMouseLeave={(e) => {
        if (!isDisabled) e.currentTarget.style.backgroundColor = customBackground ?? v.bg;
        onMouseLeaveProp?.(e);
      }}
      disabled={isDisabled}
      {...props}
    >
      {loading ? (
        <span
          style={{
            width: 16,
            height: 16,
            border: '2px solid currentColor',
            borderTopColor: 'transparent',
            borderRadius: '50%',
            animation: 'spin 0.8s linear infinite',
          }}
        />
      ) : icon ? (
        <span style={{ display: 'flex', alignItems: 'center' }}>{icon}</span>
      ) : null}
      {label}
    </motion.button>
  );
}
