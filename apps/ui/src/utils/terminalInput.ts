import type { Terminal } from '@xterm/xterm';

/** Separate terminal protocol replies from typing/paste, including during replay. */
export function attachTerminalInput(
  terminal: Terminal,
  send: (data: string, userInput: boolean, binary?: boolean) => void,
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
  // X10/UTF-8 mouse reports use onBinary instead of onData. These are byte
  // strings: UTF-8 encoding them corrupts coordinates above 127.
  const binarySubscription = terminal.onBinary((data) => {
    userInput = false;
    send(data, true, true);
  });
  return {
    dispose() {
      userSubscription?.dispose();
      dataSubscription.dispose();
      binarySubscription.dispose();
    },
  };
}

export function encodeTerminalInput(data: string, binary = false): Uint8Array<ArrayBuffer> {
  return binary ? Uint8Array.from(data, char => char.charCodeAt(0)) : new TextEncoder().encode(data);
}
