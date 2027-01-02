import { type BoardOptions, openBoard } from "../src/board/board.ts";
import { type Orca, OrcaHost } from "./host.ts";

export type { Orca } from "./host.ts";

export function worker(options: Partial<BoardOptions> = {}) {
  let close = () => {};

  function activate(orca: Orca) {
    const door = openBoard(new OrcaHost(orca), { log: m => orca.log(m), ...options, changed: revision => orca.panels.post("changed", revision) });
    orca.panels.handle("board", () => door.board());
    orca.panels.handle("open", key => door.open(key));
    orca.panels.handle("seen", at => door.seen(at));
    orca.panels.handle("act", input => door.act(input));
    orca.panels.handle("withdraw", id => door.withdraw(id));
    close = () => door.close();
  }

  return { activate, deactivate: () => close() };
}

const { activate, deactivate } = worker();
export default activate;
export { deactivate };
