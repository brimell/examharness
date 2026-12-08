import type { SettingsRow } from '../backend/host.ts';
import type { AppSnapshot } from '../core/dto.ts';
import type { PluginSettings } from '../core/types.ts';
import { bindHandle, el, errMsg, type UiHelpers } from './dom.ts';

export function renderSettingsView(container: HTMLElement, snap: AppSnapshot, ui: UiHelpers, signal: AbortSignal): void {
  let current: PluginSettings = structuredClone(snap.settings);

  const settingsPanel = el('section', 'eh-panel');
  settingsPanel.append(
    el('h2', 'eh-h2', 'ExamHarness Settings'),
    el('p', 'eh-muted', 'Configure default examination parameters, hybrid marking rules, model selection and analytics estimation thresholds. Individual examinations can override duration and negative marking.'),
  );

  // Model selection row using native LearnHarness model & thinking pickers
  const modelBox = el('div', 'eh-subcard eh-mb-sm');
  const modelHead = el('div', 'eh-spread');
  modelHead.append(
    el('div', undefined, 'Model selection for AI exam generation, past-paper extraction & semantic marking'),
  );
  const pickerRow = el('div', 'eh-row');
  const modelSlot = el('div');
  const thinkingSlot = el('div');
  const clearSlot = el('div');

  const modelValue = () => (current.modelOverride ? { provider: current.modelOverride.provider, id: current.modelOverride.id } : undefined);

  let thinkingHandle: ReturnType<NonNullable<typeof ui.ctx.ui.mountThinkingPicker>> | null = null;
  const modelHandle = bindHandle(
    ui.ctx.ui.mountModelPicker(modelSlot, {
      value: modelValue(),
      async onChange(picked) {
        const nextOverride = { provider: picked.provider, id: picked.id };
        const updated = await ui.mutate('save-settings', { modelOverride: nextOverride }, signal);
        if (updated) {
          current = structuredClone(updated.settings);
          modelHandle.update({ value: modelValue() });
          thinkingHandle?.update({ model: modelValue(), value: current.modelOverride?.thinkingLevel });
        }
      },
    }, { signal }),
    signal,
  );

  if (typeof ui.ctx.ui.mountThinkingPicker === 'function') {
    thinkingHandle = bindHandle(
      ui.ctx.ui.mountThinkingPicker(thinkingSlot, {
        model: modelValue(),
        value: current.modelOverride?.thinkingLevel,
        async onChange(level) {
          if (!current.modelOverride) return;
          const nextOverride = { ...current.modelOverride, thinkingLevel: level };
          const updated = await ui.mutate('save-settings', { modelOverride: nextOverride }, signal);
          if (updated) {
            current = structuredClone(updated.settings);
            thinkingHandle?.update({ model: modelValue(), value: current.modelOverride?.thinkingLevel });
          }
        },
      }, { signal }),
      signal,
    );
  }

  ui.button(clearSlot, 'Use LearnHarness Default', async () => {
    const updated = await ui.mutate('save-settings', { modelOverride: null }, signal);
    if (updated) {
      current = structuredClone(updated.settings);
      modelHandle.update({ value: undefined });
      thinkingHandle?.update({ model: undefined, value: undefined });
    }
  }, signal, { variant: 'ghost' });

  pickerRow.append(modelSlot, thinkingSlot, clearSlot);
  modelBox.append(modelHead, el('p', 'eh-muted eh-mt-xs', 'When unset, ExamHarness uses your LearnHarness default / strong model slot without requiring any separate API key.'), pickerRow);
  settingsPanel.append(modelBox);

  // Native controlled settings rows
  const rowsHost = el('div');
  let rowsHandle: ReturnType<typeof ui.ctx.ui.mountSettingsRows>;

  const buildRows = (): SettingsRow[] => [
    {
      type: 'number',
      key: 'defaultDurationMinutes',
      label: 'Default examination duration (minutes)',
      description: 'Applied to newly created or generated examinations unless overridden.',
      value: current.defaultDurationMinutes,
      min: 5,
      max: 1440,
      step: 5,
      validate: v => (typeof v === 'number' && v >= 1 && v <= 1440 ? undefined : 'Enter 1 to 1440 minutes.'),
      async onChange(v) {
        const res = await ui.mutate('save-settings', { defaultDurationMinutes: Number(v) }, signal);
        if (res) { current = structuredClone(res.settings); rowsHandle.update({ rows: buildRows() }); }
      },
    },
    {
      type: 'number',
      key: 'defaultQuestionCount',
      label: 'Default AI-generated question count',
      value: current.defaultQuestionCount,
      min: 1,
      max: 100,
      step: 1,
      validate: v => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 100 ? undefined : 'Enter an integer from 1 to 100.'),
      async onChange(v) {
        const res = await ui.mutate('save-settings', { defaultQuestionCount: Number(v) }, signal);
        if (res) { current = structuredClone(res.settings); rowsHandle.update({ rows: buildRows() }); }
      },
    },
    {
      type: 'text',
      key: 'defaultTargetGrade',
      label: 'Default target grade',
      description: 'Pre-filled when creating new subjects (e.g. First (A) or 75%).',
      value: current.defaultTargetGrade,
      async onChange(v) {
        const res = await ui.mutate('save-settings', { defaultTargetGrade: String(v) }, signal);
        if (res) { current = structuredClone(res.settings); rowsHandle.update({ rows: buildRows() }); }
      },
    },
    {
      type: 'dropdown',
      key: 'markingBehaviour',
      label: 'Default marking behaviour for written & programming questions',
      description: 'Objective questions are always marked deterministically without invoking an LLM.',
      value: current.markingBehaviour,
      options: [
        { value: 'ai-when-needed', label: 'Hybrid: deterministic + AI rubric evaluation when needed' },
        { value: 'manual-only', label: 'Deterministic + manual self-marking only (no marking model calls)' },
      ],
      async onChange(v) {
        const res = await ui.mutate('save-settings', { markingBehaviour: String(v) }, signal);
        if (res) { current = structuredClone(res.settings); rowsHandle.update({ rows: buildRows() }); }
      },
    },
    {
      type: 'number',
      key: 'numericalRelativeTolerance',
      label: 'Default numerical relative tolerance',
      description: 'Used when a numerical question does not specify its own absolute tolerance (e.g. 0.01 = ±1%).',
      value: current.numericalRelativeTolerance,
      min: 0,
      max: 0.5,
      step: 0.001,
      validate: v => (typeof v === 'number' && v >= 0 && v <= 1 ? undefined : 'Enter a fraction between 0 and 1.'),
      async onChange(v) {
        const res = await ui.mutate('save-settings', { numericalRelativeTolerance: Number(v) }, signal);
        if (res) { current = structuredClone(res.settings); rowsHandle.update({ rows: buildRows() }); }
      },
    },
    {
      type: 'toggle',
      key: 'negativeMarkingEnabled',
      label: 'Default negative marking on objective questions',
      description: `Deducts ${Math.round(current.defaultNegativeMarking.penaltyFraction * 100)}% of question marks for wrong choice/numerical answers (exam total floored at 0).`,
      value: current.defaultNegativeMarking.enabled,
      async onChange(v) {
        const res = await ui.mutate('save-settings', {
          defaultNegativeMarking: { ...current.defaultNegativeMarking, enabled: Boolean(v) },
        }, signal);
        if (res) { current = structuredClone(res.settings); rowsHandle.update({ rows: buildRows() }); }
      },
    },
    {
      type: 'dropdown',
      key: 'feedbackVerbosity',
      label: 'AI marking feedback verbosity',
      value: current.feedbackVerbosity,
      options: [
        { value: 'brief', label: 'Brief — concise key points' },
        { value: 'standard', label: 'Standard — balanced rubric explanation' },
        { value: 'detailed', label: 'Detailed — thorough diagnostic commentary' },
      ],
      async onChange(v) {
        const res = await ui.mutate('save-settings', { feedbackVerbosity: String(v) }, signal);
        if (res) { current = structuredClone(res.settings); rowsHandle.update({ rows: buildRows() }); }
      },
    },
    {
      type: 'number',
      key: 'autoSaveSeconds',
      label: 'Automatic answer save interval (seconds)',
      value: current.autoSaveSeconds,
      min: 1,
      max: 60,
      step: 1,
      async onChange(v) {
        const res = await ui.mutate('save-settings', { autoSaveSeconds: Number(v) }, signal);
        if (res) { current = structuredClone(res.settings); rowsHandle.update({ rows: buildRows() }); }
      },
    },
    {
      type: 'number',
      key: 'evidenceHalfLifeDays',
      label: 'Analytics recency half-life (days)',
      description: 'Controls how quickly older examination evidence decays in Beta mastery estimates.',
      value: current.evidenceHalfLifeDays,
      min: 3,
      max: 365,
      step: 1,
      async onChange(v) {
        const res = await ui.mutate('save-settings', { evidenceHalfLifeDays: Number(v) }, signal);
        if (res) { current = structuredClone(res.settings); rowsHandle.update({ rows: buildRows() }); }
      },
    },
    {
      type: 'number',
      key: 'minEvidence',
      label: 'Minimum effective evidence for mastery estimates',
      description: 'Topics or concepts below this effective question count display "Insufficient evidence" rather than noisy percentages.',
      value: current.minEvidence,
      min: 1,
      max: 25,
      step: 1,
      async onChange(v) {
        const res = await ui.mutate('save-settings', { minEvidence: Number(v) }, signal);
        if (res) { current = structuredClone(res.settings); rowsHandle.update({ rows: buildRows() }); }
      },
    },
  ];

  rowsHandle = bindHandle(
    ui.ctx.ui.mountSettingsRows(rowsHost, { rows: buildRows() }, { signal }),
    signal,
  );
  settingsPanel.append(rowsHost);
  container.append(settingsPanel);

  // Data Export, Import & Example Fixtures panel
  const dataPanel = el('section', 'eh-panel eh-stack-sm');
  dataPanel.append(
    el('h3', 'eh-h3', 'Data Portability & Example Fixtures'),
    el('p', 'eh-muted', 'All ExamHarness data is stored locally in your LearnHarness plugin data directory with zero external telemetry. Export or merge portable versioned JSON bundles (examharness-export v1).'),
  );
  const dataActions = el('div', 'eh-row');
  ui.button(dataActions, 'Export All Data (JSON)', async () => {
    try {
      const bundle = await ui.ctx.call('export-data', {});
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = el('a');
      a.href = url;
      a.download = `examharness-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      ui.setFlash('Exported ExamHarness JSON bundle.', 'info');
    } catch (err) {
      ui.setFlash(errMsg(err), 'error');
    }
  }, signal, { variant: 'outline' });

  const importInput = el('input');
  importInput.type = 'file';
  importInput.accept = '.json,application/json';
  importInput.hidden = true;
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await ui.mutate<{ state: AppSnapshot; added: Record<string, number>; skipped: Record<string, number> }>(
        'import-data',
        { bundle: parsed },
        signal,
      );
      importInput.value = '';
      if (res) {
        const addedSummary = Object.entries(res.added).map(([k, n]) => `${n} ${k}`).join(', ') || '0 new records';
        ui.setFlash(`Import complete: added ${addedSummary}.`, 'info');
      }
    } catch (err) {
      importInput.value = '';
      ui.setFlash(`Import failed: ${errMsg(err)}`, 'error');
    }
  }, { signal });
  dataActions.append(importInput);
  ui.button(dataActions, 'Import JSON Bundle…', () => importInput.click(), signal, { variant: 'outline' });

  ui.button(dataActions, 'Load Computer Systems Example Fixtures', async () => {
    await ui.mutate('load-example-fixtures', {}, signal);
    ui.setFlash('Loaded Computer Systems subject and two example examinations.', 'info');
  }, signal);

  dataPanel.append(dataActions);
  container.append(dataPanel);
}
