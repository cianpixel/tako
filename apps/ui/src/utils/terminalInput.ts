import type { Terminal } from '@xterm/xterm';

/** Separate terminal protocol replies from typing/paste, including during replay. */
export function attachTerminalInput(
  terminal: Terminal,
  send: (data: string, userInput: boolean) => void,
): { dispose(): void } {
  // Public onData combines input and automatic DSR/DA/OSC replies. The pinned
  // xterm fires this internal event synchronously before onData for keyboard,
  // IME and paste. If unavailable, fail closed: replies must not reclaim control.
  const core = (terminal as unknown as {
    _core?: { coreService?: { onUserInput?: (listener: () => void) => { dispose(): void } } };
  })._core?.coreService;
  let userInput = false;
  const userSubscription = core?.onUserInput?.(() => { userInput = true; });
  const dataSubscription = terminal.onData((data) => {
    const deliberate = userInput;
    userInput = false;
    send(data, deliberate);
  });
  return {
    dispose() {
      userSubscription?.dispose();
      dataSubscription.dispose();
    },
  };
}
