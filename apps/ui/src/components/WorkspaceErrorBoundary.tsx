import React from 'react';

// A failed lazy chunk (for example ResumeAccountModal over a mobile network)
// must not unmount the entire workspace into an empty screen.
export class WorkspaceErrorBoundary extends React.Component<
  React.PropsWithChildren,
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    window.dispatchEvent(new Event('tako:ui-error'));
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        className="h-full w-full flex flex-col items-center justify-center gap-4 bg-[#0a0a0a] text-[#acacac]"
        role="alert"
      >
        <p>Could not load part of the workspace.</p>
        <button
          className="rounded-lg bg-white/10 px-4 py-2 text-white"
          onClick={() => location.reload()}
        >
          Reload interface
        </button>
      </div>
    );
  }
}
