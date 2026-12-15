import { ValidationError } from 'class-validator';
import { DomainError, ErrorDetail, d08Error } from './d08.filter';

function flatten(errors: ValidationError[], parent = ''): ErrorDetail[] {
  const details: ErrorDetail[] = [];
  for (const error of errors) {
    const field = parent ? `${parent}.${error.property}` : error.property;
    if (error.constraints) {
      for (const code of Object.keys(error.constraints)) {
        details.push({ field, code: `FIELD_${code.toUpperCase()}`, message: 'Valeur de champ invalide.' });
      }
    }
    if (error.children?.length) details.push(...flatten(error.children, field));
  }
  return details;
}

export function validationExceptionFactory(errors: ValidationError[]): DomainError {
  return d08Error(400, 'VALIDATION_FAILED', 'Requête invalide.', false, flatten(errors));
}

export function sanitizeValidationMessage(message: string): string {
  return message.replace(/[\r\n]/g, ' ').slice(0, 300);
}