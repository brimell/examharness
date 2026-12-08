import type { PluginSettings } from '../core/types.ts';
import { bindHandle, el, type UiHelpers } from './dom.ts';

/** Shared native LearnHarness controls for the persisted ExamHarness model selection. */
export function mountModelSelection(
  container: HTMLElement,
  settings: PluginSettings,
  ui: UiHelpers,
  signal: AbortSignal,
  options: { showDefaultButton?: boolean } = {},
): { sync(settings: PluginSettings): void } {
  let current = structuredClone(settings);
  const modelSlot = el('div');
  const thinkingSlot = el('div');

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

  container.append(modelSlot, thinkingSlot);
  if (options.showDefaultButton !== false) {
    const clearSlot = el('div');
    ui.button(clearSlot, 'Use LearnHarness Default', async () => {
      const updated = await ui.mutate('save-settings', { modelOverride: null }, signal);
      if (updated) {
        current = structuredClone(updated.settings);
        modelHandle.update({ value: undefined });
        thinkingHandle?.update({ model: undefined, value: undefined });
      }
    }, signal, { variant: 'ghost' });
    container.append(clearSlot);
  }

  return {
    sync(settings) {
      current = structuredClone(settings);
      modelHandle.update({ value: modelValue() });
      thinkingHandle?.update({ model: modelValue(), value: current.modelOverride?.thinkingLevel });
    },
  };
}
