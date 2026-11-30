export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }

  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const contentType = response.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    throw new ApiError(data?.error || `Error ${response.status}`, response.status);
  }

  return data as T;
}

export async function downloadProtectedFile(
  path: string,
  filename: string,
  token: string
): Promise<void> {
  const response = await fetch(path, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    let message = 'No se pudo descargar el archivo.';
    try {
      const err = await response.json();
      if (err?.error) message = err.error;
    } catch {
      // ignore parse failure
    }
    throw new ApiError(message, response.status);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function downloadProtectedFilePost(
  path: string,
  body: unknown,
  fallbackFilename: string,
  token: string
): Promise<{ filename: string; checksum: string | null }> {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let message = 'No se pudo descargar el archivo.';
    try {
      const err = await response.json();
      if (err?.error) message = err.error;
    } catch {
      // ignore parse failure
    }
    throw new ApiError(message, response.status);
  }

  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /filename="?([^";\n]+)"?/i.exec(disposition);
  const resolvedFilename = match?.[1] || fallbackFilename;
  const checksum = response.headers.get('x-backup-checksum');

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = resolvedFilename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);

  return { filename: resolvedFilename, checksum };
}

export async function fetchProtectedTextPost(
  path: string,
  body: unknown,
  fallbackFilename: string,
  token: string
): Promise<{ text: string; filename: string }> {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let message = 'No se pudo generar el script SQL.';
    try {
      const err = await response.json();
      if (err?.error) message = err.error;
    } catch {
      // ignore parse failure
    }
    throw new ApiError(message, response.status);
  }

  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /filename="?([^";\n]+)"?/i.exec(disposition);
  const resolvedFilename = match?.[1] || fallbackFilename;
  const text = await response.text();

  return { text, filename: resolvedFilename };
}


