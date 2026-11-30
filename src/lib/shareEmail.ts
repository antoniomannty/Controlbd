export interface BuildRegistrationMailtoOptions {
  to?: string;
  url: string;
  senderName: string;
  label?: string;
  roleName?: string | null;
  autoActivate?: boolean;
  isInvite?: boolean;
}

export function buildRegistrationEmailContent(opts: BuildRegistrationMailtoOptions): {
  subject: string;
  body: string;
} {
  const cleanLabel = (opts.label ?? '').trim();
  const subject = opts.isInvite
    ? cleanLabel
      ? `Invitación de registro en BaseCore PHP (${cleanLabel})`
      : 'Invitación de registro en BaseCore PHP'
    : 'Registro de usuario en BaseCore PHP';

  const lines: string[] = [
    'Hola,',
    '',
    `${opts.senderName} te ha compartido un enlace para registrar tu cuenta en BaseCore PHP.`,
  ];

  if (opts.isInvite && opts.roleName) {
    lines.push(
      `Rol asignado: ${opts.roleName} (${
        opts.autoActivate !== false ? 'activación automática' : 'requiere aprobación de administrador'
      })`
    );
  }

  lines.push('', 'Accede al formulario de registro desde el siguiente enlace:', opts.url, '');
  lines.push('Si ya dispones de una cuenta, puedes iniciar sesión directamente desde el mismo enlace.');

  return {
    subject,
    body: lines.join('\n'),
  };
}

export function buildRegistrationMailtoUrl(opts: BuildRegistrationMailtoOptions): string {
  const cleanTo = (opts.to ?? '').replace(/[\r\n<>]/g, '').trim();
  const { subject, body } = buildRegistrationEmailContent(opts);
  const recipientPart = cleanTo ? encodeURIComponent(cleanTo) : '';
  return `mailto:${recipientPart}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export interface BuildPasswordResetMailtoOptions {
  to?: string;
  recipientName: string;
  url: string;
  rawToken: string;
  senderName: string;
  expiresAt: string;
}

export function buildPasswordResetEmailContent(opts: BuildPasswordResetMailtoOptions): {
  subject: string;
  body: string;
} {
  const subject = 'Restablecimiento de contraseña en BaseCore PHP';
  const expiryFormatted = new Date(opts.expiresAt).toLocaleString('es-ES');
  const lines = [
    `Hola ${opts.recipientName},`,
    '',
    `${opts.senderName} ha generado un enlace de un solo uso para que puedas cambiar tu contraseña en BaseCore PHP.`,
    '',
    'Enlace directo para restablecer contraseña:',
    opts.url,
    '',
    `Código de recuperación alternativo: ${opts.rawToken}`,
    `Válido hasta: ${expiryFormatted}`,
    '',
    'Si no solicitaste este cambio, ignora este mensaje o contacta con tu administrador.',
  ];
  return {
    subject,
    body: lines.join('\n'),
  };
}

export function buildPasswordResetMailtoUrl(opts: BuildPasswordResetMailtoOptions): string {
  const cleanTo = (opts.to ?? '').replace(/[\r\n<>]/g, '').trim();
  const { subject, body } = buildPasswordResetEmailContent(opts);
  const recipientPart = cleanTo ? encodeURIComponent(cleanTo) : '';
  return `mailto:${recipientPart}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

