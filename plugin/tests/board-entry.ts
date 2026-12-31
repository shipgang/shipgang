export const reply = (text: string, isError = false) => ({ value: { isError, content: [{ type: "text", text }] } });

export async function openBoard(ui: { press: (button: { key: string }) => Promise<unknown> }) {
  await ui.press({ key: "team" });
}

export function stallRead(state: { stall?: Promise<void>; started: () => void }) {
  let release!: () => void;
  state.stall = new Promise(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { state.started = resolve; });
  return { started, release };
}
