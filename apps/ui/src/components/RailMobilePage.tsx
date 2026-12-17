import React from 'react';
import { Smartphone, X } from 'lucide-react';
import { RemotePanel } from './RemotePanel';

export function RailMobilePage({ onClose }: { onClose: () => void }) {
  return (
    <section className="rail-page">
      <header className="rail-page-header">
        <Smartphone size={19} />
        <h1>Tako Mobile</h1>
        <span className="flex-1" />
        <button className="rail-icon-button" aria-label="Close Tako Mobile" onClick={onClose}>
          <X size={16} />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <RemotePanel />
      </div>
    </section>
  );
}
