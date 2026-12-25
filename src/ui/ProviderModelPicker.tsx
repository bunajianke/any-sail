import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, RefreshCw } from 'lucide-react';
import type { BackgroundRequest } from '@/shared/messages';
import { PROVIDER_PRESETS } from '@/shared/presets';
import type { ProviderProfile, ReasoningEffortLevel } from '@/shared/types';

interface ProviderModelPickerProps {
  providers: ProviderProfile[];
  activeProvider: ProviderProfile;
  onSelectProvider: (providerId: string) => void;
  onSelectModel: (providerId: string, model: string) => void;
  onSelectReasoningEffort: (providerId: string, effort: ReasoningEffortLevel) => void;
  onManageProviders: () => void;
  labels: {
    ariaLabel: string;
    switchModel: string;
    customModelPlaceholder: string;
    refreshModels: string;
    reasoningEffortLabel: string;
    effortLow: string;
    effortMedium: string;
    effortHigh: string;
    manageOrAddModel: string;
    visionBadge: string;
  };
}

function supportsReasoningEffortControl(provider: ProviderProfile): boolean {
  const lower = provider.model.toLowerCase();
  return (
    provider.baseUrl.includes('127.0.0.1:4319') ||
    provider.baseUrl.includes('localhost:4319') ||
    lower.startsWith('codex/') ||
    /^(o1|o3|o4|gpt-5|gpt-6)/.test(lower)
  );
}

function getPresetModelsForProvider(provider: ProviderProfile): string[] {
  const matched = PROVIDER_PRESETS.find((p) => {
    if (p.baseUrl !== provider.baseUrl) return false;
    if (provider.model.startsWith('codex/')) return p.key === 'local-codex-cli';
    if (provider.model.startsWith('gemini/')) return p.key === 'local-gemini-cli';
    return true;
  });
  return Array.from(
    new Set([provider.model, ...(matched?.suggestedModels ?? [])].filter(Boolean))
  );
}

export function ProviderModelPicker({
  providers,
  activeProvider,
  onSelectProvider,
  onSelectModel,
  onSelectReasoningEffort,
  onManageProviders,
  labels,
}: ProviderModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties | null>(null);
  const [modelsByProvider, setModelsByProvider] = useState<Record<string, string[]>>({});
  const [loadingModels, setLoadingModels] = useState(false);
  const [customModel, setCustomModel] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const fetchModelsFor = useCallback(async (provider: ProviderProfile) => {
    setLoadingModels(true);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'PROVIDER_LIST_MODELS',
        provider,
      } satisfies BackgroundRequest)) as {
        ok: boolean;
        models?: string[];
      };
      if (res?.models && res.models.length > 0) {
        setModelsByProvider((prev) => ({
          ...prev,
          [provider.id]: res.models!,
        }));
      }
    } catch {
      // Fall back to preset list silently
    } finally {
      setLoadingModels(false);
    }
  }, []);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const minWidth = Math.max(rect.width, 240);
    const maxWidth = Math.min(window.innerWidth - 16, Math.max(rect.width, 300));
    const width = Math.min(maxWidth, minWidth);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    setMenuStyle({
      position: 'fixed',
      top: rect.bottom + 6,
      left,
      width,
      zIndex: 9999,
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    void fetchModelsFor(activeProvider);
  }, [open, activeProvider.id, fetchModelsFor]);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  const modelOptions = Array.from(
    new Set([
      activeProvider.model,
      ...(modelsByProvider[activeProvider.id] ?? getPresetModelsForProvider(activeProvider)),
    ])
  );

  function handleCustomSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = customModel.trim();
    if (!trimmed) return;
    onSelectModel(activeProvider.id, trimmed);
    setCustomModel('');
    setOpen(false);
  }

  return (
    <div className="relative w-full">
      <button
        ref={triggerRef}
        type="button"
        aria-label={labels.ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="glass-pill flex h-8 w-full items-center justify-between gap-2 rounded-full px-3 text-left text-[11.5px] font-medium text-[var(--text)] outline-none transition-all hover:bg-[var(--surface-hover-strong)] focus-visible:ring-2 focus-visible:ring-[#0071e3]/30 cursor-pointer"
      >
        <span className="min-w-0 flex-1 truncate">
          <span>{activeProvider.name}</span>
          <span className="ml-1.5 font-normal text-[var(--text-2)]">
            {activeProvider.model}
          </span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--text-3)] transition-transform duration-200 ${
            open ? 'rotate-180 text-[var(--accent)]' : ''
          }`}
        />
      </button>

      {open &&
        menuStyle &&
        createPortal(
          <div
            ref={menuRef}
            style={menuStyle}
            className="glass-popover overflow-hidden rounded-[20px]"
          >
            {/* Section 1: Provider Switcher (shown when 2+ providers exist) */}
            {providers.length > 1 && (
              <div className="border-b border-[var(--hairline)] p-1.5 space-y-0.5 max-h-36 overflow-y-auto">
                {providers.map((p) => {
                  const isCurrent = p.id === activeProvider.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onSelectProvider(p.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-2xl px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                        isCurrent
                          ? 'bg-[#0071e3]/[0.14] text-[var(--text)] dark:bg-[#0a84ff]/[0.2]'
                          : 'text-[var(--text)] hover:bg-[var(--fill)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium">{p.name}</span>
                          {p.supportsVision && (
                            <span className="rounded-full bg-[#5e5ce6]/14 px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--indigo)] shrink-0">
                              {labels.visionBadge}
                            </span>
                          )}
                        </div>
                        <div className="truncate font-mono text-[10px] text-[var(--text-2)]">
                          {p.model}
                        </div>
                      </div>
                      {isCurrent && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Section 2: Quick Model Switcher for Active Provider */}
            <div className="flex items-center justify-between px-3 pt-2 pb-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="truncate text-[10.5px] font-semibold text-[var(--text-2)]">
                  {providers.length === 1
                    ? `${activeProvider.name} (${labels.switchModel})`
                    : labels.switchModel}
                </span>
                {providers.length === 1 && activeProvider.supportsVision && (
                  <span className="rounded-full bg-[#5e5ce6]/14 px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--indigo)] shrink-0">
                    {labels.visionBadge}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => void fetchModelsFor(activeProvider)}
                title={labels.refreshModels}
                className="rounded-full p-1 text-[var(--text-3)] hover:bg-[var(--fill)] hover:text-[var(--text)] transition-colors cursor-pointer"
              >
                <RefreshCw
                  className={`h-3 w-3 ${loadingModels ? 'animate-spin text-[var(--accent)]' : ''}`}
                />
              </button>
            </div>

            <div className="max-h-52 overflow-y-auto px-1.5 pb-1.5 space-y-0.5">
              {modelOptions.map((modelId) => {
                const isSelected = modelId === activeProvider.model;
                return (
                  <button
                    key={modelId}
                    type="button"
                    onClick={() => {
                      onSelectModel(activeProvider.id, modelId);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#0071e3]/[0.14] text-[var(--text)] dark:bg-[#0a84ff]/[0.2]'
                        : 'text-[var(--text)] hover:bg-[var(--fill)]'
                    }`}
                  >
                    <span className="truncate font-mono text-[11px]">{modelId}</span>
                    {isSelected && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Optional Reasoning Effort Segmented Control (Codex / Reasoning Models) */}
            {supportsReasoningEffortControl(activeProvider) && (
              <div className="flex items-center justify-between gap-2 border-t border-[var(--hairline)] px-3 py-2">
                <span className="text-[10.5px] font-medium text-[var(--text-2)] shrink-0">
                  {labels.reasoningEffortLabel}
                </span>
                <div className="inline-flex items-center gap-0.5 rounded-full bg-[var(--fill)] p-0.5">
                  {(
                    [
                      { value: 'low', label: labels.effortLow },
                      { value: 'medium', label: labels.effortMedium },
                      { value: 'high', label: labels.effortHigh },
                    ] as const
                  ).map((opt) => {
                    const current = activeProvider.reasoningEffort ?? 'low';
                    const active = current === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() =>
                          onSelectReasoningEffort(activeProvider.id, opt.value)
                        }
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium transition-all cursor-pointer ${
                          active
                            ? 'bg-[var(--surface-active)] text-[var(--text)] shadow-xs'
                            : 'text-[var(--text-2)] hover:text-[var(--text)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Inline custom model ID input */}
            <form
              onSubmit={handleCustomSubmit}
              className="border-t border-[var(--hairline)] px-2 py-1.5"
            >
              <input
                type="text"
                value={customModel}
                onChange={(e) => setCustomModel(e.target.value)}
                placeholder={labels.customModelPlaceholder}
                className="w-full rounded-xl bg-[var(--fill)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text)] placeholder:text-[var(--text-3)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
              />
            </form>

            {/* Footer */}
            <div className="border-t border-[var(--hairline)] p-1.5">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onManageProviders();
                }}
                className="flex w-full items-center justify-center rounded-xl px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[#0071e3]/[0.1] transition-colors cursor-pointer"
              >
                {labels.manageOrAddModel}
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
