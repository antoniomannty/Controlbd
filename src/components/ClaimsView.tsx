import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  Database,
  Download,
  ExternalLink,
  Mail,
  MessageCircle,
  PhoneCall,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import {
  AuthUser,
  ClaimFieldType,
  ClaimFormField,
  ClaimFormItem,
  ClaimFormResponseItem,
  ClaimLinkedColumnMapping,
} from '../types';

interface ClaimsViewProps {
  token: string;
  user: AuthUser;
  onNavigateToDatabase?: () => void;
}

type WorkspaceTab = 'builder' | 'share' | 'responses';
type SqlColType = 'TEXT' | 'INTEGER' | 'REAL' | 'BOOLEAN' | 'DATETIME';

const RESERVED_KEYS = new Set(['id', 'folio', 'canal_respuesta', 'fecha_respuesta']);

const FIELD_TYPE_OPTIONS: { value: ClaimFieldType; label: string }[] = [
  { value: 'text', label: 'Texto corto' },
  { value: 'textarea', label: 'Descripción / Texto largo' },
  { value: 'radio', label: 'Opción múltiple (una respuesta)' },
  { value: 'multiselect', label: 'Opción múltiple (varias respuestas)' },
  { value: 'select', label: 'Lista desplegable' },
  { value: 'phone', label: 'Teléfono' },
  { value: 'email', label: 'Correo electrónico' },
  { value: 'number', label: 'Número / Monto' },
  { value: 'date', label: 'Fecha' },
  { value: 'checkbox', label: 'Casilla única (Sí / No)' },
];

function isOptionBasedFieldType(type: ClaimFieldType): boolean {
  return type === 'select' || type === 'radio' || type === 'multiselect';
}

const SQL_TYPE_OPTIONS: { value: SqlColType; label: string }[] = [
  { value: 'TEXT', label: 'TEXT (Texto)' },
  { value: 'INTEGER', label: 'INTEGER (Entero)' },
  { value: 'REAL', label: 'REAL (Decimal / Monto)' },
  { value: 'BOOLEAN', label: 'BOOLEAN (Sí / No)' },
  { value: 'DATETIME', label: 'DATETIME (Fecha)' },
];

function slugifyIdentifier(raw: string, fallback = 'campo'): string {
  const ascii = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  let candidate = ascii || fallback;
  if (!/^[a-z_]/.test(candidate)) {
    candidate = `c_${candidate}`;
  }
  candidate = candidate.slice(0, 48);
  if (RESERVED_KEYS.has(candidate)) {
    candidate = `${candidate}_dato`;
  }
  return candidate;
}

function inferSqlType(fieldType: ClaimFieldType): SqlColType {
  if (fieldType === 'number') return 'REAL';
  if (fieldType === 'checkbox') return 'BOOLEAN';
  if (fieldType === 'date') return 'DATETIME';
  return 'TEXT';
}

function createDefaultFields(): ClaimFormField[] {
  return [
    {
      id: 'fld_nombre',
      key: 'nombre_cliente',
      label: 'Nombre completo del cliente',
      type: 'text',
      required: true,
      placeholder: 'Ej. María López',
    },
    {
      id: 'fld_telefono',
      key: 'telefono',
      label: 'Teléfono de contacto',
      type: 'phone',
      required: true,
      placeholder: 'Ej. +52 55 1234 5678',
    },
    {
      id: 'fld_correo',
      key: 'correo',
      label: 'Correo electrónico',
      type: 'email',
      required: false,
      placeholder: 'cliente@correo.com',
    },
    {
      id: 'fld_tipo',
      key: 'tipo_reclamacion',
      label: 'Motivo de la reclamación',
      type: 'select',
      required: true,
      options: [
        'Producto defectuoso o dañado',
        'Retraso en entrega',
        'Error en facturación o cobro',
        'Servicio / atención recibida',
        'Otro motivo',
      ],
    },
    {
      id: 'fld_fecha',
      key: 'fecha_incidente',
      label: 'Fecha del incidente',
      type: 'date',
      required: false,
    },
    {
      id: 'fld_monto',
      key: 'monto_reclamado',
      label: 'Monto involucrado',
      type: 'number',
      required: false,
      placeholder: '0.00',
    },
    {
      id: 'fld_descripcion',
      key: 'descripcion',
      label: 'Detalle de la llamada o reclamación',
      type: 'textarea',
      required: true,
      placeholder: 'Describe lo sucedido y la solución solicitada',
    },
    {
      id: 'fld_urgente',
      key: 'requiere_atencion_urgente',
      label: 'Requiere seguimiento prioritario',
      type: 'checkbox',
      required: false,
    },
  ];
}

function channelName(channel: ClaimFormResponseItem['channel']): string {
  switch (channel) {
    case 'email':
      return 'Correo';
    case 'whatsapp':
      return 'WhatsApp';
    case 'llamada':
      return 'Llamada';
    default:
      return 'Web';
  }
}

function formatAnswerCell(
  value: string | number | boolean | string[] | null | undefined,
  type: ClaimFieldType
): string {
  if (value === undefined || value === null || value === '') return '—';
  if (Array.isArray(value)) {
    return value.length > 0 ? value.join(', ') : '—';
  }
  if (type === 'checkbox') {
    return value === true || value === 1 || value === 'true' || value === '1' ? 'Sí' : 'No';
  }
  return String(value);
}

function escapeCsvCell(raw: string): string {
  const safe = raw.replace(/\r?\n/g, ' ');
  if (/[",;]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function ClaimsView({ token, user, onNavigateToDatabase }: ClaimsViewProps) {
  const canCreateTable = user.permissions.includes('db.schema');
  const canSyncTable =
    user.permissions.includes('db.write') || user.permissions.includes('db.schema');

  const [forms, setForms] = useState<ClaimFormItem[]>([]);
  const [loadingForms, setLoadingForms] = useState(true);
  const [selectedFormId, setSelectedFormId] = useState<number | 'new' | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('builder');
  const [formSearch, setFormSearch] = useState('');

  // Draft editor state
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [draftStatus, setDraftStatus] = useState<'active' | 'closed'>('active');
  const [draftFields, setDraftFields] = useState<ClaimFormField[]>([]);
  const [savingForm, setSavingForm] = useState(false);
  const [formNotice, setFormNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [confirmDeleteFormId, setConfirmDeleteFormId] = useState<number | null>(null);
  const [deletingForm, setDeletingForm] = useState(false);

  // Sharing state (Correo y WhatsApp)
  const [shareEmailTo, setShareEmailTo] = useState('');
  const [shareEmailSubject, setShareEmailSubject] = useState('');
  const [shareEmailBody, setShareEmailBody] = useState('');
  const [shareWhatsappPhone, setShareWhatsappPhone] = useState('');
  const [shareWhatsappText, setShareWhatsappText] = useState('');
  const [copiedFlag, setCopiedFlag] = useState<'link' | 'email' | 'whatsapp' | null>(null);

  // Responses state
  const [responses, setResponses] = useState<ClaimFormResponseItem[]>([]);
  const [loadingResponses, setLoadingResponses] = useState(false);
  const [responsesSearch, setResponsesSearch] = useState('');
  const [channelFilter, setChannelFilter] = useState<'all' | 'email' | 'whatsapp' | 'llamada' | 'web'>('all');
  const [selectedResponseIds, setSelectedResponseIds] = useState<number[]>([]);
  const [deletingResponseId, setDeletingResponseId] = useState<number | null>(null);
  const [responsesNotice, setResponsesNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Manual call entry modal
  const [showManualModal, setShowManualModal] = useState(false);
  const [manualChannel, setManualChannel] = useState<'llamada' | 'email' | 'whatsapp' | 'web'>('llamada');
  const [manualAnswers, setManualAnswers] = useState<Record<string, string | boolean | string[]>>({});
  const [savingManual, setSavingManual] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  // Create database modal
  const [showCreateDbModal, setShowCreateDbModal] = useState(false);
  const [dbTableName, setDbTableName] = useState('');
  const [dbIncludeMetadata, setDbIncludeMetadata] = useState(true);
  const [dbScope, setDbScope] = useState<'all' | 'selected'>('all');
  const [dbMappings, setDbMappings] = useState<ClaimLinkedColumnMapping[]>([]);
  const [creatingDb, setCreatingDb] = useState(false);
  const [createDbError, setCreateDbError] = useState<string | null>(null);
  const [syncingDb, setSyncingDb] = useState(false);

  const selectedForm = useMemo(
    () => (typeof selectedFormId === 'number' ? forms.find((f) => f.id === selectedFormId) ?? null : null),
    [forms, selectedFormId]
  );

  const filteredForms = useMemo(() => {
    const q = formSearch.trim().toLowerCase();
    if (!q) return forms;
    return forms.filter(
      (f) =>
        f.title.toLowerCase().includes(q) ||
        f.description.toLowerCase().includes(q) ||
        (f.linked_table_name ?? '').toLowerCase().includes(q)
    );
  }, [forms, formSearch]);

  const loadForms = useCallback(
    async (preferSelectId?: number) => {
      setLoadingForms(true);
      try {
        const res = await apiRequest<{ forms: ClaimFormItem[] }>('/api/claims/forms', { token });
        setForms(res.forms);
        setSelectedFormId((prev) => {
          if (preferSelectId && res.forms.some((f) => f.id === preferSelectId)) {
            return preferSelectId;
          }
          if (prev === 'new') return 'new';
          if (typeof prev === 'number' && res.forms.some((f) => f.id === prev)) {
            return prev;
          }
          return res.forms[0]?.id ?? 'new';
        });
      } catch (err) {
        setFormNotice({
          type: 'err',
          text: err instanceof Error ? err.message : 'No se pudieron cargar los formularios.',
        });
      } finally {
        setLoadingForms(false);
      }
    },
    [token]
  );

  useEffect(() => {
    loadForms();
  }, [loadForms]);

  // Sync draft fields when switching selected form
  useEffect(() => {
    setFormNotice(null);
    setConfirmDeleteFormId(null);
    if (selectedFormId === 'new') {
      setDraftTitle('Atención de llamada y reclamación');
      setDraftDescription(
        'Completa este formulario para registrar tu solicitud o reclamación y recibir seguimiento.'
      );
      setDraftStatus('active');
      setDraftFields(createDefaultFields());
      setResponses([]);
      setSelectedResponseIds([]);
      return;
    }

    if (selectedForm) {
      setDraftTitle(selectedForm.title);
      setDraftDescription(selectedForm.description);
      setDraftStatus(selectedForm.status);
      setDraftFields(
        selectedForm.fields.map((f) => ({
          ...f,
          options: f.options ? [...f.options] : undefined,
        }))
      );
    }
  }, [selectedFormId, selectedForm]);

  // Prepare default Email and WhatsApp templates when active form changes
  useEffect(() => {
    if (!selectedForm || typeof window === 'undefined') return;
    const base = window.location.origin;
    const emailUrl = `${base}/?claimForm=${selectedForm.public_token}&ch=email`;
    const waUrl = `${base}/?claimForm=${selectedForm.public_token}&ch=whatsapp`;

    setShareEmailSubject(`Formulario de reclamación: ${selectedForm.title}`);
    setShareEmailBody(
      `Hola,\n\nTe compartimos el enlace para completar el formulario «${selectedForm.title}» y registrar tu solicitud o reclamación:\n\n${emailUrl}\n\nAl enviarlo recibirás un folio de seguimiento.\n\nSaludos.`
    );
    setShareWhatsappText(
      `Hola, te compartimos el formulario *${selectedForm.title}* para registrar o dar seguimiento a tu reclamación.\n\nResponde aquí:\n${waUrl}`
    );
  }, [selectedForm?.id, selectedForm?.public_token, selectedForm?.title]);

  const loadResponses = useCallback(
    async (formId: number) => {
      setLoadingResponses(true);
      setResponsesNotice(null);
      try {
        const res = await apiRequest<{ responses: ClaimFormResponseItem[] }>(
          `/api/claims/forms/${formId}/responses`,
          { token }
        );
        setResponses(res.responses);
        setSelectedResponseIds([]);
      } catch (err) {
        setResponsesNotice({
          type: 'err',
          text: err instanceof Error ? err.message : 'No se pudieron cargar las respuestas.',
        });
      } finally {
        setLoadingResponses(false);
      }
    },
    [token]
  );

  useEffect(() => {
    if (typeof selectedFormId === 'number') {
      loadResponses(selectedFormId);
    }
  }, [selectedFormId, loadResponses]);

  function startNewForm() {
    setSelectedFormId('new');
    setActiveTab('builder');
    setFormNotice(null);
  }

  function handleDuplicateCurrent() {
    if (!selectedForm) return;
    setSelectedFormId('new');
    setActiveTab('builder');
    setDraftTitle(`${selectedForm.title} (Copia)`);
    setDraftDescription(selectedForm.description);
    setDraftStatus('active');
    setDraftFields(
      selectedForm.fields.map((f, idx) => ({
        ...f,
        id: `fld_${Date.now()}_${idx}`,
        options: f.options ? [...f.options] : undefined,
      }))
    );
    setFormNotice({
      type: 'ok',
      text: 'Borrador duplicado. Ajusta los campos y presiona «Guardar formulario».',
    });
  }

  function addDraftField(presetType: ClaimFieldType = 'text') {
    const idx = draftFields.length + 1;
    const isMulti = isOptionBasedFieldType(presetType);
    const newField: ClaimFormField = {
      id: `fld_${Date.now()}_${idx}`,
      key: isMulti ? `opcion_multiple_${idx}` : `campo_${idx}`,
      label: isMulti ? `Pregunta de opción múltiple ${idx}` : `Nuevo campo ${idx}`,
      type: presetType,
      required: false,
      ...(isMulti
        ? { options: ['Opción 1', 'Opción 2', 'Opción 3'] }
        : { placeholder: '' }),
    };
    setDraftFields((prev) => [...prev, newField]);
  }

  function updateDraftField(index: number, patch: Partial<ClaimFormField>) {
    setDraftFields((prev) =>
      prev.map((item, idx) => {
        if (idx !== index) return item;
        const next = { ...item, ...patch };
        if (patch.type) {
          if (isOptionBasedFieldType(patch.type)) {
            if (!next.options || next.options.length === 0) {
              next.options = ['Opción 1', 'Opción 2'];
            }
          } else {
            delete next.options;
          }
        }
        return next;
      })
    );
  }

  function addOptionToField(fieldIndex: number) {
    setDraftFields((prev) =>
      prev.map((item, idx) => {
        if (idx !== fieldIndex) return item;
        const curr = item.options ?? [];
        if (curr.length >= 40) return item;
        return { ...item, options: [...curr, `Opción ${curr.length + 1}`] };
      })
    );
  }

  function updateOptionInField(fieldIndex: number, optIndex: number, value: string) {
    setDraftFields((prev) =>
      prev.map((item, idx) => {
        if (idx !== fieldIndex) return item;
        const curr = [...(item.options ?? [])];
        curr[optIndex] = value;
        return { ...item, options: curr };
      })
    );
  }

  function removeOptionFromField(fieldIndex: number, optIndex: number) {
    setDraftFields((prev) =>
      prev.map((item, idx) => {
        if (idx !== fieldIndex) return item;
        const curr = item.options ?? [];
        if (curr.length <= 1) return item;
        return { ...item, options: curr.filter((_, i) => i !== optIndex) };
      })
    );
  }

  function moveDraftField(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= draftFields.length) return;
    setDraftFields((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }

  function removeDraftField(index: number) {
    if (draftFields.length <= 1) return;
    setDraftFields((prev) => prev.filter((_, idx) => idx !== index));
  }

  async function handleSaveForm(e: React.FormEvent) {
    e.preventDefault();
    setFormNotice(null);

    if (draftTitle.trim().length < 2) {
      setFormNotice({ type: 'err', text: 'Ingresa un título de al menos 2 caracteres.' });
      return;
    }

    // Ensure unique valid keys before sending
    const seen = new Set<string>(RESERVED_KEYS);
    const preparedFields = draftFields.map((f, idx) => {
      const baseKey = slugifyIdentifier(f.key || f.label, `campo_${idx + 1}`);
      let candidate = baseKey;
      let suffix = 2;
      while (seen.has(candidate)) {
        candidate = `${baseKey.slice(0, 40)}_${suffix++}`;
      }
      seen.add(candidate);
      return {
        ...f,
        key: candidate,
      };
    });

    setSavingForm(true);
    try {
      if (selectedFormId === 'new' || !selectedForm) {
        const res = await apiRequest<{ form: ClaimFormItem }>('/api/claims/forms', {
          method: 'POST',
          token,
          body: {
            title: draftTitle.trim(),
            description: draftDescription.trim(),
            status: draftStatus,
            fields: preparedFields,
          },
        });
        await loadForms(res.form.id);
        setSelectedFormId(res.form.id);
        setFormNotice({
          type: 'ok',
          text: 'Formulario guardado. Ya puedes enviarlo por Correo o WhatsApp.',
        });
      } else {
        const res = await apiRequest<{ form: ClaimFormItem }>(
          `/api/claims/forms/${selectedForm.id}`,
          {
            method: 'PUT',
            token,
            body: {
              title: draftTitle.trim(),
              description: draftDescription.trim(),
              status: draftStatus,
              fields: preparedFields,
            },
          }
        );
        setForms((prev) => prev.map((f) => (f.id === res.form.id ? res.form : f)));
        setFormNotice({ type: 'ok', text: 'Cambios del formulario guardados.' });
      }
    } catch (err) {
      setFormNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'No se pudo guardar el formulario.',
      });
    } finally {
      setSavingForm(false);
    }
  }

  async function handleToggleFormStatus() {
    if (!selectedForm) return;
    const nextStatus = selectedForm.status === 'active' ? 'closed' : 'active';
    setSavingForm(true);
    setFormNotice(null);
    try {
      const res = await apiRequest<{ form: ClaimFormItem }>(
        `/api/claims/forms/${selectedForm.id}`,
        {
          method: 'PUT',
          token,
          body: {
            title: selectedForm.title,
            description: selectedForm.description,
            status: nextStatus,
            fields: selectedForm.fields,
          },
        }
      );
      setForms((prev) => prev.map((f) => (f.id === res.form.id ? res.form : f)));
      setDraftStatus(res.form.status);
      setFormNotice({
        type: 'ok',
        text:
          res.form.status === 'active'
            ? 'Formulario activado para recibir respuestas.'
            : 'Formulario cerrado; no recibirá nuevas respuestas públicas.',
      });
    } catch (err) {
      setFormNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'No se pudo cambiar el estado.',
      });
    } finally {
      setSavingForm(false);
    }
  }

  async function handleDeleteForm(formId: number) {
    setDeletingForm(true);
    setFormNotice(null);
    try {
      await apiRequest(`/api/claims/forms/${formId}`, { method: 'DELETE', token });
      setConfirmDeleteFormId(null);
      const remaining = forms.filter((f) => f.id !== formId);
      setForms(remaining);
      setSelectedFormId(remaining[0]?.id ?? 'new');
    } catch (err) {
      setFormNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'No se pudo eliminar el formulario.',
      });
    } finally {
      setDeletingForm(false);
    }
  }

  async function handleCopy(kind: 'link' | 'email' | 'whatsapp', text: string) {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedFlag(kind);
      setTimeout(() => {
        setCopiedFlag((curr) => (curr === kind ? null : curr));
      }, 2200);
    }
  }

  function openManualResponseModal() {
    if (!selectedForm) return;
    const blank: Record<string, string | boolean | string[]> = {};
    for (const f of selectedForm.fields) {
      blank[f.key] = f.type === 'checkbox' ? false : f.type === 'multiselect' ? [] : '';
    }
    setManualAnswers(blank);
    setManualChannel('llamada');
    setManualError(null);
    setShowManualModal(true);
  }

  function toggleManualMultiselectOption(fieldKey: string, optionValue: string) {
    setManualAnswers((prev) => {
      const curr = Array.isArray(prev[fieldKey]) ? (prev[fieldKey] as string[]) : [];
      const exists = curr.includes(optionValue);
      return {
        ...prev,
        [fieldKey]: exists ? curr.filter((x) => x !== optionValue) : [...curr, optionValue],
      };
    });
  }

  async function handleSaveManualResponse(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedForm) return;
    setManualError(null);
    setSavingManual(true);
    try {
      const res = await apiRequest<{ response: ClaimFormResponseItem }>(
        `/api/claims/forms/${selectedForm.id}/responses`,
        {
          method: 'POST',
          token,
          body: {
            channel: manualChannel,
            answers: manualAnswers,
          },
        }
      );
      setResponses((prev) => [res.response, ...prev]);
      setForms((prev) =>
        prev.map((f) =>
          f.id === selectedForm.id
            ? {
                ...f,
                responses_count: f.responses_count + 1,
                unsynced_count: f.unsynced_count + 1,
              }
            : f
        )
      );
      setShowManualModal(false);
      setResponsesNotice({
        type: 'ok',
        text: `Respuesta ${res.response.folio} registrada (${channelName(res.response.channel)}).`,
      });
    } catch (err) {
      setManualError(
        err instanceof Error ? err.message : 'No se pudo guardar la respuesta.'
      );
    } finally {
      setSavingManual(false);
    }
  }

  async function handleDeleteResponse(responseId: number) {
    if (!selectedForm) return;
    setDeletingResponseId(responseId);
    setResponsesNotice(null);
    try {
      await apiRequest(`/api/claims/forms/${selectedForm.id}/responses/${responseId}`, {
        method: 'DELETE',
        token,
      });
      const removed = responses.find((r) => r.id === responseId);
      setResponses((prev) => prev.filter((r) => r.id !== responseId));
      setSelectedResponseIds((prev) => prev.filter((id) => id !== responseId));
      setForms((prev) =>
        prev.map((f) =>
          f.id === selectedForm.id
            ? {
                ...f,
                responses_count: Math.max(0, f.responses_count - 1),
                unsynced_count:
                  removed && !removed.synced_to_table_at
                    ? Math.max(0, f.unsynced_count - 1)
                    : f.unsynced_count,
              }
            : f
        )
      );
    } catch (err) {
      setResponsesNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'No se pudo eliminar la respuesta.',
      });
    } finally {
      setDeletingResponseId(null);
    }
  }

  function openCreateDatabaseModal() {
    if (!selectedForm) return;
    const baseName = slugifyIdentifier(selectedForm.title, 'reclamaciones');
    const suggested = baseName.endsWith('_bd') ? baseName : `${baseName.slice(0, 38)}_respuestas`;
    setDbTableName(suggested);
    setDbIncludeMetadata(true);
    setDbScope(selectedResponseIds.length > 0 ? 'selected' : 'all');
    const seen = new Set<string>(['id', 'folio', 'canal_respuesta', 'fecha_respuesta']);
    const initialMap: ClaimLinkedColumnMapping[] = selectedForm.fields.map((f, idx) => {
      let colName = slugifyIdentifier(f.key || f.label, `col_${idx + 1}`);
      let suffix = 2;
      while (seen.has(colName)) {
        colName = `${colName.slice(0, 40)}_${suffix++}`;
      }
      seen.add(colName);
      return {
        sourceFieldKey: f.key,
        columnName: colName,
        type: inferSqlType(f.type),
      };
    });
    setDbMappings(initialMap);
    setCreateDbError(null);
    setShowCreateDbModal(true);
  }

  async function handleCreateDatabaseTable(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedForm) return;
    setCreateDbError(null);

    const trimmedName = dbTableName.trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmedName)) {
      setCreateDbError(
        'El nombre de la tabla debe empezar con letra o guion bajo y usar solo letras, números y _.'
      );
      return;
    }

    setCreatingDb(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        tableName: string;
        insertedCount: number;
        form: ClaimFormItem;
      }>(`/api/claims/forms/${selectedForm.id}/create-table`, {
        method: 'POST',
        token,
        body: {
          tableName: trimmedName,
          includeMetadata: dbIncludeMetadata,
          columns: dbMappings,
          responseIds: dbScope === 'selected' ? selectedResponseIds : undefined,
        },
      });
      setForms((prev) => prev.map((f) => (f.id === res.form.id ? res.form : f)));
      await loadResponses(selectedForm.id);
      setShowCreateDbModal(false);
      setResponsesNotice({
        type: 'ok',
        text: `Tabla «${res.tableName}» creada en Base de Datos con ${res.insertedCount} registro(s).`,
      });
    } catch (err) {
      setCreateDbError(
        err instanceof Error ? err.message : 'No se pudo crear la base de datos.'
      );
    } finally {
      setCreatingDb(false);
    }
  }

  async function handleSyncLinkedTable() {
    if (!selectedForm) return;
    setSyncingDb(true);
    setResponsesNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        tableName: string;
        insertedCount: number;
        form: ClaimFormItem;
      }>(`/api/claims/forms/${selectedForm.id}/sync-table`, {
        method: 'POST',
        token,
      });
      setForms((prev) => prev.map((f) => (f.id === res.form.id ? res.form : f)));
      await loadResponses(selectedForm.id);
      setResponsesNotice({
        type: 'ok',
        text:
          res.insertedCount > 0
            ? `Se sincronizaron ${res.insertedCount} respuesta(s) nuevas en «${res.tableName}».`
            : `La tabla «${res.tableName}» ya estaba al día.`,
      });
    } catch (err) {
      setResponsesNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'No se pudieron sincronizar las respuestas.',
      });
    } finally {
      setSyncingDb(false);
    }
  }

  function handleExportCsv() {
    if (!selectedForm || filteredResponses.length === 0) return;
    const headers = [
      'Folio',
      'Canal',
      'Fecha',
      ...selectedForm.fields.map((f) => f.label),
      'Sincronizado BD',
    ];
    const lines = [
      headers.map(escapeCsvCell).join(','),
      ...filteredResponses.map((r) =>
        [
          r.folio,
          channelName(r.channel),
          r.created_at,
          ...selectedForm.fields.map((f) => formatAnswerCell(r.answers[f.key], f.type)),
          r.synced_to_table_at ? 'Sí' : 'No',
        ]
          .map(escapeCsvCell)
          .join(',')
      ),
    ];
    // Include UTF-8 BOM so Excel opens Spanish accents cleanly
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slugifyIdentifier(selectedForm.title, 'reclamaciones')}_respuestas.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  const filteredResponses = useMemo(() => {
    const q = responsesSearch.trim().toLowerCase();
    return responses.filter((r) => {
      if (channelFilter !== 'all' && r.channel !== channelFilter) return false;
      if (!q) return true;
      if (r.folio.toLowerCase().includes(q)) return true;
      if (r.respondent_label.toLowerCase().includes(q)) return true;
      if (channelName(r.channel).toLowerCase().includes(q)) return true;
      return Object.values(r.answers).some((v) =>
        String(v ?? '')
          .toLowerCase()
          .includes(q)
      );
    });
  }, [responses, responsesSearch, channelFilter]);

  const responseStats = useMemo(() => {
    const total = responses.length;
    const emailWa = responses.filter(
      (r) => r.channel === 'email' || r.channel === 'whatsapp'
    ).length;
    const callWeb = responses.filter(
      (r) => r.channel === 'llamada' || r.channel === 'web'
    ).length;
    const pendingSync = responses.filter((r) => !r.synced_to_table_at).length;
    return { total, emailWa, callWeb, pendingSync };
  }, [responses]);

  const publicBaseUrl =
    typeof window !== 'undefined' && selectedForm
      ? `${window.location.origin}/?claimForm=${selectedForm.public_token}`
      : '';

  const mailtoHref = useMemo(() => {
    const recipient = shareEmailTo.trim();
    const subject = encodeURIComponent(shareEmailSubject);
    const body = encodeURIComponent(shareEmailBody);
    return `mailto:${encodeURIComponent(recipient)}?subject=${subject}&body=${body}`;
  }, [shareEmailTo, shareEmailSubject, shareEmailBody]);

  const whatsappHref = useMemo(() => {
    const digits = shareWhatsappPhone.replace(/\D+/g, '');
    const encoded = encodeURIComponent(shareWhatsappText);
    return digits
      ? `https://wa.me/${digits}?text=${encoded}`
      : `https://api.whatsapp.com/send?text=${encoded}`;
  }, [shareWhatsappPhone, shareWhatsappText]);

  const allFilteredSelected =
    filteredResponses.length > 0 &&
    filteredResponses.every((r) => selectedResponseIds.includes(r.id));

  function toggleSelectAllFiltered() {
    if (allFilteredSelected) {
      const filteredSet = new Set(filteredResponses.map((r) => r.id));
      setSelectedResponseIds((prev) => prev.filter((id) => !filteredSet.has(id)));
    } else {
      const merged = new Set([...selectedResponseIds, ...filteredResponses.map((r) => r.id)]);
      setSelectedResponseIds(Array.from(merged));
    }
  }

  function toggleSingleSelection(id: number) {
    setSelectedResponseIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  return (
    <div className="space-y-6">
      {/* Encabezado */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-950 tracking-tight">
            Formularios de llamadas y reclamaciones
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Diseña formularios de atención, compártelos por correo electrónico o WhatsApp y convierte
            las respuestas recibidas en una tabla real de Base de Datos.
          </p>
        </div>
        <button
          type="button"
          onClick={startNewForm}
          className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>Nuevo formulario</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Lista lateral de formularios */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900">
                Mis formularios ({forms.length})
              </span>
              <button
                type="button"
                onClick={() => loadForms()}
                disabled={loadingForms}
                title="Recargar formularios"
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingForms ? 'animate-spin' : ''}`} />
              </button>
            </div>
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={formSearch}
                onChange={(e) => setFormSearch(e.target.value)}
                placeholder="Buscar formulario o tabla..."
                className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          </div>

          {loadingForms ? (
            <div className="p-4 space-y-2.5">
              <div className="h-14 bg-slate-100 rounded-lg animate-pulse" />
              <div className="h-14 bg-slate-100 rounded-lg animate-pulse" />
            </div>
          ) : filteredForms.length === 0 ? (
            <div className="p-6 text-center space-y-2">
              <ClipboardList className="w-6 h-6 text-slate-400 mx-auto" aria-hidden="true" />
              <p className="text-xs font-medium text-slate-700">
                {forms.length === 0
                  ? 'Aún no has creado ningún formulario'
                  : 'No hay coincidencias con tu búsqueda'}
              </p>
              <p className="text-[11px] text-slate-500">
                Usa el editor de la derecha para crear tu primer formulario de reclamaciones.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
              {filteredForms.map((item) => {
                const isSelected = selectedFormId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedFormId(item.id)}
                    className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                      isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`text-sm font-semibold truncate ${
                          isSelected ? 'text-blue-900' : 'text-slate-900'
                        }`}
                      >
                        {item.title}
                      </span>
                      <span
                        className={`text-[11px] font-medium shrink-0 inline-flex items-center gap-1 ${
                          item.status === 'active' ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            item.status === 'active' ? 'bg-emerald-600' : 'bg-slate-400'
                          }`}
                        />
                        {item.status === 'active' ? 'Activo' : 'Cerrado'}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500 tabular-nums flex flex-wrap items-center gap-x-1.5">
                      <span>{item.fields.length} campos</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-slate-700">
                        {item.responses_count} respuesta(s)
                      </span>
                      {item.linked_table_name && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-blue-700 truncate">
                            {item.linked_table_name}
                          </span>
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Espacio principal de trabajo */}
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-slate-500">
                {selectedFormId === 'new' || !selectedForm
                  ? 'Creando nuevo formulario'
                  : `Formulario #${selectedForm.id} · ${
                      selectedForm.status === 'active' ? 'Activo' : 'Cerrado'
                    }`}
              </div>
              <h3 className="text-base font-semibold text-slate-950 truncate">
                {selectedFormId === 'new' || !selectedForm
                  ? draftTitle || 'Nuevo formulario de reclamaciones'
                  : selectedForm.title}
              </h3>
            </div>

            {selectedForm && selectedFormId !== 'new' && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={savingForm}
                  onClick={handleToggleFormStatus}
                  className="h-8 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  {selectedForm.status === 'active' ? 'Cerrar formulario' : 'Reabrir formulario'}
                </button>
                <button
                  type="button"
                  onClick={handleDuplicateCurrent}
                  className="h-8 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 whitespace-nowrap cursor-pointer"
                >
                  Duplicar
                </button>
                {confirmDeleteFormId === selectedForm.id ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={deletingForm}
                      onClick={() => handleDeleteForm(selectedForm.id)}
                      className="h-8 px-3 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      {deletingForm ? 'Eliminando...' : 'Confirmar borrado'}
                    </button>
                    <button
                      type="button"
                      disabled={deletingForm}
                      onClick={() => setConfirmDeleteFormId(null)}
                      className="h-8 px-2.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs text-slate-700 cursor-pointer"
                    >
                      Cancelar
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteFormId(selectedForm.id)}
                    className="h-8 px-2.5 rounded-lg border border-red-200 hover:bg-red-50 text-red-700 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Eliminar</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Pestañas */}
          <div className="px-5 border-b border-slate-200 bg-slate-50/60 flex items-center gap-1 overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('builder')}
              className={`h-10 px-3.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'builder'
                  ? 'border-blue-700 text-blue-800 font-semibold'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              1. Diseñar formulario
            </button>
            <button
              type="button"
              disabled={!selectedForm || selectedFormId === 'new'}
              onClick={() => setActiveTab('share')}
              className={`h-10 px-3.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                activeTab === 'share'
                  ? 'border-blue-700 text-blue-800 font-semibold'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              2. Enviar por Correo y WhatsApp
            </button>
            <button
              type="button"
              disabled={!selectedForm || selectedFormId === 'new'}
              onClick={() => setActiveTab('responses')}
              className={`h-10 px-3.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                activeTab === 'responses'
                  ? 'border-blue-700 text-blue-800 font-semibold'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              3. Respuestas y Base de Datos
              {selectedForm && selectedFormId !== 'new' && (
                <span className="ml-1.5 font-mono tabular-nums text-[11px] text-slate-500">
                  ({selectedForm.responses_count})
                </span>
              )}
            </button>
          </div>

          {/* TAB 1: DISEÑADOR */}
          {activeTab === 'builder' && (
            <form onSubmit={handleSaveForm} className="p-5 space-y-5">
              {formNotice && (
                <div
                  role={formNotice.type === 'err' ? 'alert' : 'status'}
                  className={`rounded-lg border px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 ${
                    formNotice.type === 'err'
                      ? 'border-red-200 bg-red-50 text-red-800'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  }`}
                >
                  <span>{formNotice.text}</span>
                  {formNotice.type === 'ok' && selectedForm && selectedFormId !== 'new' && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('share')}
                      className="text-emerald-900 font-semibold underline whitespace-nowrap cursor-pointer"
                    >
                      Ir a enviar
                    </button>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-8">
                  <label
                    htmlFor="claim-form-title"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Título del formulario *
                  </label>
                  <input
                    id="claim-form-title"
                    type="text"
                    required
                    maxLength={120}
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    placeholder="Ej. Registro de llamada y reclamación de servicio"
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div className="md:col-span-4">
                  <label
                    htmlFor="claim-form-status"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Estado de recepción
                  </label>
                  <select
                    id="claim-form-status"
                    value={draftStatus}
                    onChange={(e) =>
                      setDraftStatus(e.target.value === 'closed' ? 'closed' : 'active')
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  >
                    <option value="active">Activo (recibe respuestas)</option>
                    <option value="closed">Cerrado (solo consulta)</option>
                  </select>
                </div>
                <div className="md:col-span-12">
                  <label
                    htmlFor="claim-form-desc"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Instrucciones para quien responde
                  </label>
                  <textarea
                    id="claim-form-desc"
                    rows={2}
                    maxLength={600}
                    value={draftDescription}
                    onChange={(e) => setDraftDescription(e.target.value)}
                    placeholder="Indica brevemente qué datos deben completar los clientes..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
              </div>

              {/* Preguntas / campos */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-semibold text-slate-900">
                      Preguntas y campos del formulario ({draftFields.length})
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Cada campo se convertirá automáticamente en una columna sugerida al crear la
                      base de datos.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => addDraftField('radio')}
                      disabled={draftFields.length >= 40}
                      className="h-8 px-3 rounded-lg border border-blue-200 bg-blue-50/70 hover:bg-blue-100/70 text-xs font-medium text-blue-900 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Agregar opción múltiple</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => addDraftField('text')}
                      disabled={draftFields.length >= 40}
                      className="h-8 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Agregar campo</span>
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                  {draftFields.map((field, idx) => (
                    <div key={field.id} className="p-4 bg-white space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-mono font-semibold text-slate-500 tabular-nums">
                          Campo #{idx + 1}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveDraftField(idx, -1)}
                            title="Subir campo"
                            aria-label={`Subir campo ${field.label}`}
                            className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === draftFields.length - 1}
                            onClick={() => moveDraftField(idx, 1)}
                            title="Bajar campo"
                            aria-label={`Bajar campo ${field.label}`}
                            className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={draftFields.length <= 1}
                            onClick={() => removeDraftField(idx)}
                            title="Quitar campo"
                            aria-label={`Quitar campo ${field.label}`}
                            className="p-1.5 rounded-md text-slate-400 hover:bg-red-50 hover:text-red-700 disabled:opacity-30 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                        <div className="sm:col-span-5">
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Etiqueta visible *
                          </label>
                          <input
                            type="text"
                            required
                            maxLength={100}
                            value={field.label}
                            onChange={(e) => {
                              const newLabel = e.target.value;
                              const wasAuto =
                                field.key.startsWith('campo_') ||
                                field.key === slugifyIdentifier(field.label);
                              updateDraftField(idx, {
                                label: newLabel,
                                ...(wasAuto ? { key: slugifyIdentifier(newLabel, `campo_${idx + 1}`) } : {}),
                              });
                            }}
                            className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-xs text-slate-900"
                          />
                        </div>

                        <div className="sm:col-span-4">
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Tipo de respuesta
                          </label>
                          <select
                            value={field.type}
                            onChange={(e) =>
                              updateDraftField(idx, { type: e.target.value as ClaimFieldType })
                            }
                            className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                          >
                            {FIELD_TYPE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="sm:col-span-3">
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Clave interna
                          </label>
                          <input
                            type="text"
                            maxLength={48}
                            value={field.key}
                            onChange={(e) =>
                              updateDraftField(idx, {
                                key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                              })
                            }
                            className="w-full h-9 px-2.5 rounded-lg border border-slate-300 font-mono text-xs text-slate-700"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-start">
                        {isOptionBasedFieldType(field.type) ? (
                          <div className="sm:col-span-9 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-medium text-slate-600">
                                Opciones de respuesta ({(field.options ?? []).length})
                              </span>
                              <button
                                type="button"
                                onClick={() => addOptionToField(idx)}
                                disabled={(field.options ?? []).length >= 40}
                                className="text-[11px] font-medium text-blue-700 hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                              >
                                <Plus className="w-3 h-3" aria-hidden="true" />
                                <span>Añadir opción</span>
                              </button>
                            </div>
                            <div className="space-y-1.5">
                              {(field.options ?? []).map((opt, optIdx) => (
                                <div key={`${field.id}-opt-${optIdx}`} className="flex items-center gap-2">
                                  <span className="text-[11px] font-mono text-slate-400 w-5 text-right tabular-nums shrink-0">
                                    {optIdx + 1}.
                                  </span>
                                  <input
                                    type="text"
                                    maxLength={100}
                                    value={opt}
                                    onChange={(e) =>
                                      updateOptionInField(idx, optIdx, e.target.value)
                                    }
                                    placeholder={`Opción ${optIdx + 1}`}
                                    className="flex-1 min-w-0 h-8 px-2.5 rounded-lg border border-slate-300 text-xs text-slate-900"
                                  />
                                  <button
                                    type="button"
                                    disabled={(field.options ?? []).length <= 1}
                                    onClick={() => removeOptionFromField(idx, optIdx)}
                                    title="Quitar opción"
                                    aria-label={`Quitar opción ${optIdx + 1}`}
                                    className="p-1.5 rounded-md text-slate-400 hover:text-red-700 hover:bg-red-50 disabled:opacity-30 cursor-pointer shrink-0"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : field.type !== 'checkbox' && field.type !== 'date' ? (
                          <div className="sm:col-span-9">
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">
                              Texto de ayuda (placeholder)
                            </label>
                            <input
                              type="text"
                              maxLength={120}
                              value={field.placeholder ?? ''}
                              onChange={(e) =>
                                updateDraftField(idx, { placeholder: e.target.value })
                              }
                              placeholder="Opcional"
                              className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-xs text-slate-900"
                            />
                          </div>
                        ) : (
                          <div className="sm:col-span-9" />
                        )}

                        <div className="sm:col-span-3 pt-4 sm:pt-5 flex justify-start sm:justify-end">
                          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={field.required}
                              onChange={(e) =>
                                updateDraftField(idx, { required: e.target.checked })
                              }
                              className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                            />
                            <span>Obligatorio</span>
                          </label>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-2 flex flex-wrap items-center justify-end gap-2.5">
                <button
                  type="submit"
                  disabled={savingForm}
                  className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {savingForm
                      ? 'Guardando...'
                      : selectedFormId === 'new' || !selectedForm
                        ? 'Crear y guardar formulario'
                        : 'Guardar cambios'}
                  </span>
                </button>
              </div>
            </form>
          )}

          {/* TAB 2: ENVIAR POR CORREO Y WHATSAPP */}
          {activeTab === 'share' && selectedForm && (
            <div className="p-5 space-y-5">
              {selectedForm.status !== 'active' && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Este formulario está marcado como <strong>Cerrado</strong>. Reábrelo para que
                    los destinatarios puedan enviar sus respuestas.
                  </span>
                  <button
                    type="button"
                    onClick={handleToggleFormStatus}
                    className="h-8 px-3 rounded-lg bg-amber-900 hover:bg-amber-950 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    Reabrir ahora
                  </button>
                </div>
              )}

              {/* Enlace directo */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2">
                <div className="text-xs font-semibold text-slate-900">
                  Enlace directo del formulario para responder
                </div>
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={publicBaseUrl}
                    aria-label="Enlace directo del formulario"
                    className="flex-1 min-w-0 h-9 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={() => handleCopy('link', publicBaseUrl)}
                    className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedFlag === 'link' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-slate-500" />
                    )}
                    <span>{copiedFlag === 'link' ? 'Enlace copiado' : 'Copiar enlace'}</span>
                  </button>
                  <a
                    href={publicBaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                    <span>Vista previa</span>
                  </a>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* Tarjeta Correo electrónico */}
                <div className="rounded-xl border border-slate-200 p-4 space-y-3.5">
                  <div className="flex items-center gap-2">
                    <Mail className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                    <h4 className="text-sm font-semibold text-slate-950">
                      Enviar por Correo electrónico
                    </h4>
                  </div>

                  <div>
                    <label
                      htmlFor="share-email-to"
                      className="block text-[11px] font-medium text-slate-600 mb-1"
                    >
                      Correo del destinatario (opcional)
                    </label>
                    <input
                      id="share-email-to"
                      type="email"
                      value={shareEmailTo}
                      onChange={(e) => setShareEmailTo(e.target.value)}
                      placeholder="cliente@empresa.com"
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="share-email-subject"
                      className="block text-[11px] font-medium text-slate-600 mb-1"
                    >
                      Asunto del correo
                    </label>
                    <input
                      id="share-email-subject"
                      type="text"
                      value={shareEmailSubject}
                      onChange={(e) => setShareEmailSubject(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="share-email-body"
                      className="block text-[11px] font-medium text-slate-600 mb-1"
                    >
                      Mensaje (incluye enlace de seguimiento por correo)
                    </label>
                    <textarea
                      id="share-email-body"
                      rows={5}
                      value={shareEmailBody}
                      onChange={(e) => setShareEmailBody(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 leading-relaxed"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <a
                      href={mailtoHref}
                      className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Send className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Abrir en correo</span>
                    </a>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy('email', `Asunto: ${shareEmailSubject}\n\n${shareEmailBody}`)
                      }
                      className="h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      {copiedFlag === 'email' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-700" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-slate-500" />
                      )}
                      <span>{copiedFlag === 'email' ? 'Copiado' : 'Copiar texto'}</span>
                    </button>
                  </div>
                </div>

                {/* Tarjeta WhatsApp */}
                <div className="rounded-xl border border-slate-200 p-4 space-y-3.5">
                  <div className="flex items-center gap-2">
                    <MessageCircle className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                    <h4 className="text-sm font-semibold text-slate-950">
                      Enviar por WhatsApp
                    </h4>
                  </div>

                  <div>
                    <label
                      htmlFor="share-wa-phone"
                      className="block text-[11px] font-medium text-slate-600 mb-1"
                    >
                      Número con código de país (opcional)
                    </label>
                    <input
                      id="share-wa-phone"
                      type="tel"
                      value={shareWhatsappPhone}
                      onChange={(e) => setShareWhatsappPhone(e.target.value)}
                      placeholder="Ej. +52 55 1234 5678 (vacío para elegir contacto)"
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="share-wa-text"
                      className="block text-[11px] font-medium text-slate-600 mb-1"
                    >
                      Mensaje de WhatsApp (incluye enlace de seguimiento)
                    </label>
                    <textarea
                      id="share-wa-text"
                      rows={7}
                      value={shareWhatsappText}
                      onChange={(e) => setShareWhatsappText(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 leading-relaxed"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <a
                      href={whatsappHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-9 px-3.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Abrir en WhatsApp</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => handleCopy('whatsapp', shareWhatsappText)}
                      className="h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      {copiedFlag === 'whatsapp' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-700" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-slate-500" />
                      )}
                      <span>{copiedFlag === 'whatsapp' ? 'Copiado' : 'Copiar mensaje'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: RESPUESTAS Y CREAR BASE DE DATOS */}
          {activeTab === 'responses' && selectedForm && (
            <div className="p-5 space-y-5">
              {/* Métricas de respuestas */}
              <div className="grid grid-cols-2 sm:grid-cols-4 border border-slate-200 rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Total respuestas</div>
                  <div className="mt-1 text-xl font-bold text-slate-950 tabular-nums">
                    {responseStats.total}
                  </div>
                </div>
                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Correo / WhatsApp</div>
                  <div className="mt-1 text-xl font-bold text-slate-950 tabular-nums">
                    {responseStats.emailWa}
                  </div>
                </div>
                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Llamada / Web</div>
                  <div className="mt-1 text-xl font-bold text-slate-950 tabular-nums">
                    {responseStats.callWeb}
                  </div>
                </div>
                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Pendientes de BD</div>
                  <div className="mt-1 text-xl font-bold text-slate-950 tabular-nums">
                    {responseStats.pendingSync}
                  </div>
                </div>
              </div>

              {responsesNotice && (
                <div
                  role={responsesNotice.type === 'err' ? 'alert' : 'status'}
                  className={`rounded-lg border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                    responsesNotice.type === 'err'
                      ? 'border-red-200 bg-red-50 text-red-800'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  }`}
                >
                  <span>{responsesNotice.text}</span>
                  {responsesNotice.type === 'ok' &&
                    selectedForm.linked_table_exists &&
                    onNavigateToDatabase && (
                      <button
                        type="button"
                        onClick={onNavigateToDatabase}
                        className="font-semibold underline whitespace-nowrap cursor-pointer"
                      >
                        Ver en Base de Datos
                      </button>
                    )}
                </div>
              )}

              {/* Estado de base de datos vinculada */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                    <Database className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                    {selectedForm.linked_table_name && selectedForm.linked_table_exists ? (
                      <span>
                        Base de datos vinculada:{' '}
                        <span className="font-mono text-blue-800">
                          {selectedForm.linked_table_name}
                        </span>
                      </span>
                    ) : selectedForm.linked_table_name && !selectedForm.linked_table_exists ? (
                      <span className="text-amber-900">
                        La tabla anterior ({selectedForm.linked_table_name}) ya no existe en Base de
                        Datos
                      </span>
                    ) : (
                      <span>Convierte estas respuestas en una tabla de Base de Datos</span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-600">
                    {selectedForm.linked_table_name && selectedForm.linked_table_exists
                      ? selectedForm.unsynced_count > 0
                        ? `Hay ${selectedForm.unsynced_count} respuesta(s) nueva(s) listas para sincronizar con esta tabla.`
                        : 'Todas las respuestas actuales están sincronizadas con la tabla.'
                      : 'Define el nombre de la tabla, ajusta tipos de columnas y guarda las respuestas directamente en SQLite.'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {selectedForm.linked_table_name && selectedForm.linked_table_exists ? (
                    <>
                      {canSyncTable && (
                        <button
                          type="button"
                          disabled={syncingDb || selectedForm.unsynced_count === 0}
                          onClick={handleSyncLinkedTable}
                          className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${syncingDb ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          <span>
                            {syncingDb
                              ? 'Sincronizando...'
                              : `Sincronizar nuevas (${selectedForm.unsynced_count})`}
                          </span>
                        </button>
                      )}
                      {onNavigateToDatabase && (
                        <button
                          type="button"
                          onClick={onNavigateToDatabase}
                          className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800 whitespace-nowrap cursor-pointer"
                        >
                          Abrir Base de Datos
                        </button>
                      )}
                      {canCreateTable && (
                        <button
                          type="button"
                          onClick={openCreateDatabaseModal}
                          className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 whitespace-nowrap cursor-pointer"
                        >
                          Crear otra tabla
                        </button>
                      )}
                    </>
                  ) : canCreateTable ? (
                    <button
                      type="button"
                      onClick={openCreateDatabaseModal}
                      className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Database className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Crear base de datos con respuestas</span>
                    </button>
                  ) : (
                    <span className="text-[11px] text-amber-800 font-medium">
                      Requiere permiso db.schema para crear tablas nuevas
                    </span>
                  )}
                </div>
              </div>

              {/* Barra de acciones de respuestas */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
                  <div className="relative flex-1 min-w-[180px] max-w-xs">
                    <Search
                      className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={responsesSearch}
                      onChange={(e) => setResponsesSearch(e.target.value)}
                      placeholder="Buscar folio o respuesta..."
                      className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-300 text-xs text-slate-900"
                    />
                  </div>
                  <select
                    aria-label="Filtrar por canal"
                    value={channelFilter}
                    onChange={(e) =>
                      setChannelFilter(
                        e.target.value as 'all' | 'email' | 'whatsapp' | 'llamada' | 'web'
                      )
                    }
                    className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
                  >
                    <option value="all">Todos los canales</option>
                    <option value="llamada">Llamada</option>
                    <option value="email">Correo</option>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="web">Web</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={openManualResponseModal}
                    className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <PhoneCall className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                    <span>Registrar llamada</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredResponses.length === 0}
                    onClick={handleExportCsv}
                    className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
                    <span>Exportar CSV</span>
                  </button>
                </div>
              </div>

              {/* Tabla de respuestas */}
              {loadingResponses ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  Cargando respuestas recibidas...
                </div>
              ) : filteredResponses.length === 0 ? (
                <div className="border border-slate-200 rounded-xl p-8 text-center space-y-2">
                  <p className="text-sm font-medium text-slate-800">
                    {responses.length === 0
                      ? 'Este formulario aún no tiene respuestas registradas'
                      : 'Ninguna respuesta coincide con el filtro actual'}
                  </p>
                  <p className="text-xs text-slate-500">
                    Envía el enlace por Correo o WhatsApp, o registra directamente una llamada
                    telefónica.
                  </p>
                </div>
              ) : (
                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-600">
                        <th className="px-3 py-2.5 w-8">
                          <input
                            type="checkbox"
                            aria-label="Seleccionar todas las respuestas visibles"
                            checked={allFilteredSelected}
                            onChange={toggleSelectAllFiltered}
                            className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                          />
                        </th>
                        <th className="px-3 py-2.5 whitespace-nowrap">Folio</th>
                        <th className="px-3 py-2.5 whitespace-nowrap">Canal</th>
                        <th className="px-3 py-2.5 whitespace-nowrap">Fecha</th>
                        {selectedForm.fields.slice(0, 4).map((f) => (
                          <th key={f.id} className="px-3 py-2.5 whitespace-nowrap max-w-[180px] truncate">
                            {f.label}
                          </th>
                        ))}
                        <th className="px-3 py-2.5 whitespace-nowrap">Estado BD</th>
                        <th className="px-3 py-2.5 text-right whitespace-nowrap">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredResponses.map((resp) => (
                        <tr key={resp.id} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2.5">
                            <input
                              type="checkbox"
                              aria-label={`Seleccionar respuesta ${resp.folio}`}
                              checked={selectedResponseIds.includes(resp.id)}
                              onChange={() => toggleSingleSelection(resp.id)}
                              className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                            />
                          </td>
                          <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                            {resp.folio}
                          </td>
                          <td className="px-3 py-2.5 text-slate-700 whitespace-nowrap">
                            {channelName(resp.channel)}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                            {resp.created_at}
                          </td>
                          {selectedForm.fields.slice(0, 4).map((f) => (
                            <td
                              key={f.id}
                              className="px-3 py-2.5 text-slate-800 max-w-[180px] truncate"
                              title={formatAnswerCell(resp.answers[f.key], f.type)}
                            >
                              {formatAnswerCell(resp.answers[f.key], f.type)}
                            </td>
                          ))}
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            {resp.synced_to_table_at ? (
                              <span className="text-emerald-700 font-medium inline-flex items-center gap-1">
                                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Sincronizado</span>
                              </span>
                            ) : (
                              <span className="text-slate-500">Pendiente</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              disabled={deletingResponseId === resp.id}
                              onClick={() => handleDeleteResponse(resp.id)}
                              aria-label={`Eliminar respuesta ${resp.folio}`}
                              className="p-1.5 rounded-md text-slate-400 hover:text-red-700 hover:bg-red-50 disabled:opacity-40 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Modal: Registrar llamada / respuesta manual */}
      {showManualModal && selectedForm && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4"
          onClick={() => {
            if (!savingManual) setShowManualModal(false);
          }}
        >
          <div
            className="w-full max-w-xl bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden max-h-[90dvh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <PhoneCall className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-slate-950 truncate">
                  Registrar respuesta manual — {selectedForm.title}
                </h3>
              </div>
              <button
                type="button"
                disabled={savingManual}
                onClick={() => setShowManualModal(false)}
                aria-label="Cerrar ventana"
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveManualResponse} className="p-6 space-y-4 overflow-y-auto">
              {manualError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
                >
                  {manualError}
                </div>
              )}

              <div>
                <label
                  htmlFor="manual-channel-select"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Canal de atención
                </label>
                <select
                  id="manual-channel-select"
                  value={manualChannel}
                  onChange={(e) =>
                    setManualChannel(
                      e.target.value as 'llamada' | 'email' | 'whatsapp' | 'web'
                    )
                  }
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                >
                  <option value="llamada">Llamada telefónica</option>
                  <option value="email">Correo electrónico</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="web">Web / Presencial</option>
                </select>
              </div>

              {selectedForm.fields.map((field) => {
                const inputId = `manual-field-${field.id}`;
                const val = manualAnswers[field.key];
                if (field.type === 'checkbox') {
                  return (
                    <label
                      key={field.id}
                      htmlFor={inputId}
                      className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 cursor-pointer"
                    >
                      <input
                        id={inputId}
                        type="checkbox"
                        checked={Boolean(val)}
                        onChange={(e) =>
                          setManualAnswers((prev) => ({
                            ...prev,
                            [field.key]: e.target.checked,
                          }))
                        }
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                      />
                      <span className="text-xs text-slate-800">
                        {field.label}
                        {field.required && <span className="text-red-600 ml-1">*</span>}
                      </span>
                    </label>
                  );
                }

                return (
                  <div key={field.id}>
                    <label
                      htmlFor={inputId}
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      {field.label}
                      {field.required && <span className="text-red-600 ml-1">*</span>}
                    </label>
                    {field.type === 'textarea' ? (
                      <textarea
                        id={inputId}
                        rows={3}
                        required={field.required}
                        value={String(val ?? '')}
                        onChange={(e) =>
                          setManualAnswers((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900"
                      />
                    ) : field.type === 'radio' ? (
                      <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/50 p-2.5">
                        {(field.options ?? []).map((opt, optIdx) => (
                          <label
                            key={opt}
                            className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer"
                          >
                            <input
                              type="radio"
                              name={inputId}
                              required={field.required && optIdx === 0}
                              checked={String(val ?? '') === opt}
                              onChange={() =>
                                setManualAnswers((prev) => ({ ...prev, [field.key]: opt }))
                              }
                              className="h-4 w-4 border-slate-300 text-blue-700"
                            />
                            <span>{opt}</span>
                          </label>
                        ))}
                      </div>
                    ) : field.type === 'multiselect' ? (
                      <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/50 p-2.5">
                        {(field.options ?? []).map((opt) => {
                          const selectedList = Array.isArray(val) ? val : [];
                          return (
                            <label
                              key={opt}
                              className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={selectedList.includes(opt)}
                                onChange={() => toggleManualMultiselectOption(field.key, opt)}
                                className="h-4 w-4 rounded border-slate-300 text-blue-700"
                              />
                              <span>{opt}</span>
                            </label>
                          );
                        })}
                      </div>
                    ) : field.type === 'select' ? (
                      <select
                        id={inputId}
                        required={field.required}
                        value={String(val ?? '')}
                        onChange={(e) =>
                          setManualAnswers((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      >
                        <option value="">Selecciona una opción...</option>
                        {(field.options ?? []).map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id={inputId}
                        type={
                          field.type === 'phone'
                            ? 'tel'
                            : field.type === 'number'
                              ? 'number'
                              : field.type
                        }
                        step={field.type === 'number' ? 'any' : undefined}
                        required={field.required}
                        value={String(val ?? '')}
                        onChange={(e) =>
                          setManualAnswers((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        placeholder={field.placeholder || ''}
                        className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900"
                      />
                    )}
                  </div>
                );
              })}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={savingManual}
                  onClick={() => setShowManualModal(false)}
                  className="h-9 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingManual}
                  className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {savingManual ? 'Guardando...' : 'Guardar respuesta'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Crear base de datos con las respuestas */}
      {showCreateDbModal && selectedForm && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4"
          onClick={() => {
            if (!creatingDb) setShowCreateDbModal(false);
          }}
        >
          <div
            className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden max-h-[90dvh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Database className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-slate-950 truncate">
                  Crear tabla de Base de Datos desde respuestas
                </h3>
              </div>
              <button
                type="button"
                disabled={creatingDb}
                onClick={() => setShowCreateDbModal(false)}
                aria-label="Cerrar ventana"
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateDatabaseTable} className="p-6 space-y-4 overflow-y-auto">
              {createDbError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
                >
                  {createDbError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                <div className="sm:col-span-7">
                  <label
                    htmlFor="create-db-table-name"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Nombre de la nueva tabla *
                  </label>
                  <input
                    id="create-db-table-name"
                    type="text"
                    required
                    value={dbTableName}
                    onChange={(e) =>
                      setDbTableName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label
                    htmlFor="create-db-scope"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Respuestas a importar
                  </label>
                  <select
                    id="create-db-scope"
                    value={dbScope}
                    onChange={(e) =>
                      setDbScope(e.target.value === 'selected' ? 'selected' : 'all')
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                  >
                    <option value="all">Todas las respuestas ({responses.length})</option>
                    {selectedResponseIds.length > 0 && (
                      <option value="selected">
                        Solo seleccionadas ({selectedResponseIds.length})
                      </option>
                    )}
                  </select>
                </div>
              </div>

              <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dbIncludeMetadata}
                  onChange={(e) => setDbIncludeMetadata(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                <span className="text-xs text-slate-800">
                  Incluir columnas de seguimiento:{' '}
                  <span className="font-mono text-slate-700">
                    folio, canal_respuesta, fecha_respuesta
                  </span>
                </span>
              </label>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-900">
                  Mapeo de campos del formulario a columnas SQL
                </div>
                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {dbMappings.map((mapping, idx) => {
                    const sourceField = selectedForm.fields.find(
                      (f) => f.key === mapping.sourceFieldKey
                    );
                    return (
                      <div
                        key={mapping.sourceFieldKey}
                        className="px-3.5 py-2.5 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center"
                      >
                        <div className="sm:col-span-4 text-xs text-slate-700 truncate">
                          {sourceField?.label ?? mapping.sourceFieldKey}
                        </div>
                        <div className="sm:col-span-5">
                          <input
                            type="text"
                            required
                            value={mapping.columnName}
                            onChange={(e) => {
                              const cleaned = e.target.value
                                .toLowerCase()
                                .replace(/[^a-z0-9_]/g, '_');
                              setDbMappings((prev) =>
                                prev.map((m, mIdx) =>
                                  mIdx === idx ? { ...m, columnName: cleaned } : m
                                )
                              );
                            }}
                            aria-label={`Nombre de columna para ${sourceField?.label ?? mapping.sourceFieldKey}`}
                            className="w-full h-8 px-2.5 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
                          />
                        </div>
                        <div className="sm:col-span-3">
                          <select
                            value={mapping.type}
                            onChange={(e) =>
                              setDbMappings((prev) =>
                                prev.map((m, mIdx) =>
                                  mIdx === idx ? { ...m, type: e.target.value as SqlColType } : m
                                )
                              )
                            }
                            aria-label={`Tipo SQL para ${mapping.columnName}`}
                            className="w-full h-8 px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                          >
                            {SQL_TYPE_OPTIONS.map((t) => (
                              <option key={t.value} value={t.value}>
                                {t.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={creatingDb}
                  onClick={() => setShowCreateDbModal(false)}
                  className="h-9 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={creatingDb}
                  className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Database className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{creatingDb ? 'Creando tabla...' : 'Crear tabla en Base de Datos'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
