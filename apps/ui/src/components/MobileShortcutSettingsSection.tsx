import {RetainedOverlay} from './overlays/RadixOverlays';
import React, { useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useTranslation } from '../i18n';
import {
  BUILTIN_KEY_MAP,
  useMobileTerminalKeyConfig,
} from '../utils/mobileTerminalKeys';
import { MobileCustomKeyModal } from './MobileCustomKeyModal';

export const MobileShortcutSettingsSection: React.FC = () => {
  const { t } = useTranslation();
  const {
    config,
    addCustomKey,
    removeCustomKey,
    toggleBuiltinHidden,
    reorderBuiltins,
    toggleCustomHidden,
    reorderCustomKeys,
    resetDefaults,
    setSmartRailEnabled,
  } = useMobileTerminalKeyConfig();

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [dragBuiltinIdx, setDragBuiltinIdx] = useState<number | null>(null);
  const [dragCustomIdx, setDragCustomIdx] = useState<number | null>(null);

  return (
    <div className="space-y-4">
      {/* Smart Rail toggle */}
      <div className="rounded-xl border border-white/[0.07] bg-[#1c1c1c] px-4 py-3 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#f0f0f0]">
            {t('mobileKeys.smartRailTitle', 'Smart rail')}
          </div>
          <div className="text-[11.5px] text-[#737373] mt-0.5">
            {t('mobileKeys.smartRailDesc', 'Shows keys for what your agent is doing')}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={config.smartRailEnabled}
          aria-label={t('mobileKeys.smartRailTitle', 'Smart rail')}
          onClick={() => setSmartRailEnabled(!config.smartRailEnabled)}
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
            config.smartRailEnabled
              ? 'bg-[#f0f0f0] border-[#f0f0f0]'
              : 'bg-[#2a2a2a] border-white/[0.12]'
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
              config.smartRailEnabled ? 'translate-x-4.5 bg-[#0a0a0a]' : 'translate-x-0.5 bg-[#a3a3a3]'
            }`}
          />
        </button>
      </div>

      {/* Custom Shortcuts */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#737373]">
            {t('mobileKeys.customShortcutsHeading', 'Mobile Custom Shortcuts')}
          </span>
          <button
            type="button"
            onClick={() => setAddModalOpen(true)}
            className="inline-flex items-center gap-1 rounded-md border border-white/[0.09] bg-white/[0.04] hover:bg-white/[0.08] px-2.5 py-1 text-[11px] font-medium text-[#e5e5e5] transition-colors cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>{t('mobileKeys.addCustomShortcut', 'Add Custom Shortcut…')}</span>
          </button>
        </div>

        <div className="rounded-xl border border-white/[0.07] bg-[#1c1c1c] divide-y divide-white/[0.06] overflow-hidden">
          {config.customKeys.length === 0 ? (
            <div className="px-4 py-3.5 text-xs text-[#737373]">
              {t(
                'mobileKeys.noCustomShortcuts',
                'No custom shortcuts yet. Add key combos or text macros for your mobile key bar.',
              )}
            </div>
          ) : (
            config.customKeys.map((item, idx) => (
              <div
                key={item.id}
                draggable
                onDragStart={() => setDragCustomIdx(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragCustomIdx !== null) {
                    reorderCustomKeys(dragCustomIdx, idx);
                  }
                  setDragCustomIdx(null);
                }}
                onDragEnd={() => setDragCustomIdx(null)}
                className="flex items-center gap-2.5 px-3 py-2.5 hover:bg-white/[0.02]"
              >
                <GripVertical className="w-4 h-4 text-[#525252] shrink-0 cursor-grab" />
                <span className="px-2 py-0.5 rounded-md bg-[#262626] border border-white/[0.1] font-mono text-xs font-medium text-[#f0f0f0] shrink-0">
                  {item.label}
                </span>
                <span className="flex-1 min-w-0 truncate text-[11.5px] font-mono text-[#737373]">
                  {item.kind === 'macro'
                    ? `${item.command ?? ''}${item.pressEnter ? ' ↵' : ''}`
                    : t('mobileKeys.shortcutCombo', 'Shortcut Combo')}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => reorderCustomKeys(idx, idx - 1)}
                    aria-label={t('common.moveUp', 'Move up')}
                    className="p-1 rounded text-[#8a8a8a] hover:text-[#f0f0f0] hover:bg-white/[0.06] disabled:opacity-25 cursor-pointer"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === config.customKeys.length - 1}
                    onClick={() => reorderCustomKeys(idx, idx + 1)}
                    aria-label={t('common.moveDown', 'Move down')}
                    className="p-1 rounded text-[#8a8a8a] hover:text-[#f0f0f0] hover:bg-white/[0.06] disabled:opacity-25 cursor-pointer"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={!item.hidden}
                    aria-label={`Toggle ${item.label}`}
                    onClick={() => toggleCustomHidden(item.id)}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                      !item.hidden
                        ? 'bg-[#f0f0f0] border-[#f0f0f0]'
                        : 'bg-[#2a2a2a] border-white/[0.12]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                        !item.hidden ? 'translate-x-4.5 bg-[#0a0a0a]' : 'translate-x-0.5 bg-[#a3a3a3]'
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeCustomKey(item.id)}
                    aria-label={t('common.remove', 'Remove')}
                    className="p-1 rounded text-[#8a8a8a] hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Built-in Terminal Bar Keys */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#737373]">
            {t('mobileKeys.builtinKeysHeading', 'Mobile Key Bar (Built-in Keys)')}
          </span>
          <button
            type="button"
            onClick={resetDefaults}
            className="inline-flex items-center gap-1 rounded-md border border-white/[0.09] bg-white/[0.04] hover:bg-white/[0.08] px-2.5 py-1 text-[11px] font-medium text-[#e5e5e5] transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>{t('mobileKeys.resetDefaults', 'Reset Defaults')}</span>
          </button>
        </div>

        <div className="rounded-xl border border-white/[0.07] bg-[#1c1c1c] divide-y divide-white/[0.06] overflow-hidden">
          {config.builtinOrder.map((id, idx) => {
            const def = BUILTIN_KEY_MAP.get(id);
            if (!def) return null;
            const visible = !config.hiddenBuiltins.includes(id);
            return (
              <div
                key={id}
                draggable
                onDragStart={() => setDragBuiltinIdx(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragBuiltinIdx !== null) {
                    reorderBuiltins(dragBuiltinIdx, idx);
                  }
                  setDragBuiltinIdx(null);
                }}
                onDragEnd={() => setDragBuiltinIdx(null)}
                className="flex items-center gap-2.5 px-3 py-2 hover:bg-white/[0.02]"
              >
                <GripVertical className="w-4 h-4 text-[#525252] shrink-0 cursor-grab" />
                <span className="min-w-[44px] text-center px-2 py-0.5 rounded-md bg-[#262626] border border-white/[0.08] font-mono text-xs font-medium text-[#f0f0f0]">
                  {def.label}
                </span>
                <span className="flex-1 text-[11.5px] text-[#737373]">
                  {def.repeatable ? t('mobileKeys.repeatableHint', 'Hold to repeat') : ''}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => reorderBuiltins(idx, idx - 1)}
                    aria-label={t('common.moveUp', 'Move up')}
                    className="p-1 rounded text-[#8a8a8a] hover:text-[#f0f0f0] hover:bg-white/[0.06] disabled:opacity-25 cursor-pointer"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === config.builtinOrder.length - 1}
                    onClick={() => reorderBuiltins(idx, idx + 1)}
                    aria-label={t('common.moveDown', 'Move down')}
                    className="p-1 rounded text-[#8a8a8a] hover:text-[#f0f0f0] hover:bg-white/[0.06] disabled:opacity-25 cursor-pointer"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={visible}
                    aria-label={`Toggle ${def.label}`}
                    onClick={() => toggleBuiltinHidden(id)}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                      visible
                        ? 'bg-[#f0f0f0] border-[#f0f0f0]'
                        : 'bg-[#2a2a2a] border-white/[0.12]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                        visible ? 'translate-x-4.5 bg-[#0a0a0a]' : 'translate-x-0.5 bg-[#a3a3a3]'
                      }`}
                    />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <RetainedOverlay>{(addModalOpen) && <MobileCustomKeyModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onAdd={addCustomKey}
      />}</RetainedOverlay>
    </div>
  );
};
