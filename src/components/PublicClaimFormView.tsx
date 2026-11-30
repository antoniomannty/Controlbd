import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  Lock,
  Send,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { ClaimFormField, PublicClaimFormInfo } from '../types';

interface PublicClaimFormViewProps {
  formToken: string;
  initialChannel?: 'web' | 'email' | 'whatsapp';
  onBackToApp?: () => void;
}

function channelLabel(channel: 'web' | 'email' | 'whatsapp'): string {
  if (channel === 'email') return 'Enlace recibido por correo electrónico';
  if (channel === 'whatsapp') return 'Enlace recibido por WhatsApp';
  return 'Formulario web directo';
}

export function PublicClaimFormView({
  formToken,
  initialChannel = 'web',
  onBackToApp,
}: PublicClaimFormViewProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formInfo, setFormInfo] = useState<PublicClaimFormInfo | null>(null);
  const [answers, setAnswers] = useState<Record<string, string | boolean | string[]>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<{
    folio: string;
    created_at: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    async function loadForm() {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await apiRequest<{ form: PublicClaimFormInfo }>(
          `/api/claims/public/${encodeURIComponent(formToken)}`
        );
        if (!active) return;
        setFormInfo(res.form);
        const initial: Record<string, string | boolean | string[]> = {};
        for (const f of res.form.fields) {
          initial[f.key] = f.type === 'checkbox' ? false : f.type === 'multiselect' ? [] : '';
        }
        setAnswers(initial);
      } catch (err) {
        if (!active) return;
        setLoadError(
          err instanceof Error ? err.message : 'No se pudo cargar el formulario solicitado.'
        );
      } finally {
        if (active) setLoading(false);
      }
    }
    loadForm();
    return () => {
      active = false;
    };
  }, [formToken]);

  function updateField(field: ClaimFormField, value: string | boolean | string[]) {
    setAnswers((prev) => ({ ...prev, [field.key]: value }));
  }

  function toggleMultiChoiceOption(fieldKey: string, optionValue: string) {
    setAnswers((prev) => {
      const current = Array.isArray(prev[fieldKey]) ? (prev[fieldKey] as string[]) : [];
      const exists = current.includes(optionValue);
      return {
        ...prev,
        [fieldKey]: exists
          ? current.filter((item) => item !== optionValue)
          : [...current, optionValue],
      };
    });
  }

  function resetForAnother() {
    if (!formInfo) return;
    const blank: Record<string, string | boolean | string[]> = {};
    for (const f of formInfo.fields) {
      blank[f.key] = f.type === 'checkbox' ? false : f.type === 'multiselect' ? [] : '';
    }
    setAnswers(blank);
    setSubmitError(null);
    setSubmittedResult(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!formInfo || formInfo.status !== 'active') return;
    setSubmitError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; folio: string; created_at: string }>(
        `/api/claims/public/${encodeURIComponent(formToken)}/submit`,
        {
          method: 'POST',
          body: {
            answers,
            channel: initialChannel,
          },
        }
      );
      setSubmittedResult({ folio: res.folio, created_at: res.created_at });
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'No se pudo enviar tu respuesta. Intenta de nuevo.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col justify-between py-8 px-4 sm:px-6">
      <div className="w-full max-w-2xl mx-auto">
        <div className="mb-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <ClipboardList className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
            <span>Atención y Reclamaciones</span>
          </div>
          {onBackToApp && (
            <button
              type="button"
              onClick={onBackToApp}
              className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Acceso del sistema</span>
            </button>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          {loading ? (
            <div className="p-8 space-y-4">
              <div className="h-6 w-2/3 bg-slate-100 rounded animate-pulse" />
              <div className="h-4 w-full bg-slate-100 rounded animate-pulse" />
              <div className="pt-4 space-y-3">
                <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                <div className="h-24 bg-slate-100 rounded-lg animate-pulse" />
              </div>
            </div>
          ) : loadError || !formInfo ? (
            <div className="p-8 text-center space-y-3">
              <div className="mx-auto w-10 h-10 rounded-full bg-red-50 border border-red-200 flex items-center justify-center text-red-700">
                <AlertCircle className="w-5 h-5" aria-hidden="true" />
              </div>
              <h1 className="text-lg font-semibold text-slate-950">Formulario no disponible</h1>
              <p className="text-sm text-slate-600 max-w-md mx-auto">
                {loadError ?? 'El enlace que abriste no corresponde a un formulario activo.'}
              </p>
              {onBackToApp && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={onBackToApp}
                    className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium cursor-pointer"
                  >
                    Ir al inicio de sesión
                  </button>
                </div>
              )}
            </div>
          ) : formInfo.status !== 'active' ? (
            <div className="p-8 text-center space-y-3">
              <div className="mx-auto w-10 h-10 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-800">
                <Lock className="w-5 h-5" aria-hidden="true" />
              </div>
              <h1 className="text-lg font-semibold text-slate-950">{formInfo.title}</h1>
              <p className="text-sm text-slate-600 max-w-md mx-auto">
                Este formulario se encuentra cerrado y ya no recibe nuevas respuestas en este momento.
              </p>
            </div>
          ) : submittedResult ? (
            <div className="p-8 space-y-5">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <h1 className="text-lg font-semibold text-slate-950">
                    Reclamación registrada correctamente
                  </h1>
                  <p className="mt-1 text-sm text-slate-600">
                    Gracias por enviar tus datos en <strong className="text-slate-900">{formInfo.title}</strong>.
                    Conserva tu folio de seguimiento para cualquier consulta posterior.
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <div className="text-slate-500">Folio asignado</div>
                  <div className="mt-0.5 font-mono text-base font-bold text-slate-950 tabular-nums">
                    {submittedResult.folio}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Fecha de registro</div>
                  <div className="mt-0.5 font-mono font-medium text-slate-800 tabular-nums">
                    {submittedResult.created_at}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={resetForAnother}
                  className="h-9 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 whitespace-nowrap cursor-pointer"
                >
                  Enviar otra respuesta
                </button>
                {onBackToApp && (
                  <button
                    type="button"
                    onClick={onBackToApp}
                    className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    Ir al sistema
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="px-6 py-5 border-b border-slate-200 bg-slate-50/70">
                <div className="text-[11px] font-medium text-slate-500">
                  {channelLabel(initialChannel)} · Los campos marcados con * son obligatorios
                </div>
                <h1 className="mt-1 text-xl font-bold text-slate-950 tracking-tight">
                  {formInfo.title}
                </h1>
                {formInfo.description && (
                  <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                    {formInfo.description}
                  </p>
                )}
              </div>

              <form onSubmit={handleSubmit} className="p-6 space-y-4">
                {submitError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
                  >
                    {submitError}
                  </div>
                )}

                {formInfo.fields.map((field) => {
                  const inputId = `pub-claim-${field.id}`;
                  const val = answers[field.key];

                  if (field.type === 'checkbox') {
                    return (
                      <label
                        key={field.id}
                        htmlFor={inputId}
                        className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50/60 px-3.5 py-3 cursor-pointer"
                      >
                        <input
                          id={inputId}
                          type="checkbox"
                          checked={Boolean(val)}
                          onChange={(e) => updateField(field, e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                        />
                        <span className="text-sm text-slate-800">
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
                        className="block text-sm font-medium text-slate-800 mb-1.5"
                      >
                        {field.label}
                        {field.required && <span className="text-red-600 ml-1">*</span>}
                      </label>

                      {field.type === 'textarea' ? (
                        <textarea
                          id={inputId}
                          required={field.required}
                          rows={4}
                          value={String(val ?? '')}
                          onChange={(e) => updateField(field, e.target.value)}
                          placeholder={field.placeholder || 'Escribe los detalles aquí...'}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                        />
                      ) : field.type === 'radio' ? (
                        <fieldset className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/50 p-3">
                          {(field.options ?? []).map((opt, optIdx) => {
                            const optId = `${inputId}-opt-${optIdx}`;
                            const checked = String(val ?? '') === opt;
                            return (
                              <label
                                key={opt}
                                htmlFor={optId}
                                className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm cursor-pointer transition-colors ${
                                  checked
                                    ? 'border-blue-600 bg-blue-50/70 text-slate-950 font-medium'
                                    : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-800'
                                }`}
                              >
                                <input
                                  id={optId}
                                  type="radio"
                                  name={inputId}
                                  required={field.required && optIdx === 0}
                                  value={opt}
                                  checked={checked}
                                  onChange={() => updateField(field, opt)}
                                  className="h-4 w-4 border-slate-300 text-blue-700 focus:ring-blue-600"
                                />
                                <span>{opt}</span>
                              </label>
                            );
                          })}
                        </fieldset>
                      ) : field.type === 'multiselect' ? (
                        <fieldset className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/50 p-3">
                          {(field.options ?? []).map((opt, optIdx) => {
                            const optId = `${inputId}-chk-${optIdx}`;
                            const selectedList = Array.isArray(val) ? val : [];
                            const checked = selectedList.includes(opt);
                            return (
                              <label
                                key={opt}
                                htmlFor={optId}
                                className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm cursor-pointer transition-colors ${
                                  checked
                                    ? 'border-blue-600 bg-blue-50/70 text-slate-950 font-medium'
                                    : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-800'
                                }`}
                              >
                                <input
                                  id={optId}
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleMultiChoiceOption(field.key, opt)}
                                  className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                                />
                                <span>{opt}</span>
                              </label>
                            );
                          })}
                        </fieldset>
                      ) : field.type === 'select' ? (
                        <select
                          id={inputId}
                          required={field.required}
                          value={String(val ?? '')}
                          onChange={(e) => updateField(field, e.target.value)}
                          className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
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
                          onChange={(e) => updateField(field, e.target.value)}
                          placeholder={field.placeholder || ''}
                          className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                        />
                      )}
                    </div>
                  );
                })}

                <div className="pt-2 flex items-center justify-end">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="h-10 px-5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                  >
                    <Send className="w-4 h-4" aria-hidden="true" />
                    <span>{submitting ? 'Enviando respuesta...' : 'Enviar respuesta'}</span>
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>

      <footer className="mt-8 text-center text-xs text-slate-400">
        Formulario seguro de atención y seguimiento de reclamaciones
      </footer>
    </div>
  );
}
