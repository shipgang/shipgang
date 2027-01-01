// Every contact this app can reach, on this machine and through the relay, and the one a name or contact means.
import pTimeout from "p-timeout";
import { isRecord, ShipGangError, type Contact } from "./protocol.ts";
import { MachineRoutes, addressOf, fault, isContact, isId, splitAddress, type Heard, type Listed, type Route } from "./routes.ts";
import { rejoin, type RelayLink } from "./relay-link.ts";

export type Target = Contact | string;

// A bare name means this machine only, so a question meant for a closed session here never lands elsewhere.
// The relay marks a second "lead" on one machine as "lead~ab12".
const baseName = (name: string) => name.replace(/(~[^@]*)?@[^@]*$/, "");
// The cause comes first; the Claude Code step is written for that case only, as the receiver may be any program,
// and left out when the relay or the join file is the cause.
// Nobody answered to that name, address or id: only this is worth a second look.
class Nobody extends ShipGangError {}
const notOpen = (name: string, more = "", step = true) => new Nobody("unavailable", "Nobody named " + JSON.stringify(name) + " is open." + more
  + (step ? " To reach a Claude Code session, run /shipgang pair there." : ""));
// The relay's list may wait for a relay that accepted and went quiet, so it has a limit of its own.
const LIST_MS = 3_000;
const quoted = (c: Listed) => JSON.stringify(c.name) + " (" + c.address + ")";
// What one lookup has seen, so its second look does not ask the relay again.
interface Look { seen?: { listed: Listed[]; heard: Heard }; far?: Promise<Listed[]> }

export class Directory {
  readonly #machine: MachineRoutes;
  readonly #relay: RelayLink;

  constructor(machine: MachineRoutes, relay: RelayLink) {
    this.#machine = machine;
    this.#relay = relay;
  }

  #relayContacts(): Promise<Listed[]> {
    return pTimeout(this.#relayList(), { milliseconds: LIST_MS, message: new ShipGangError("unavailable", "no list in " + LIST_MS / 1000 + " s") });
  }

  async #relayList(): Promise<Listed[]> {
    const route = await this.#relay.route();
    if (!route) return [];
    const result = await route.call({ op: "list" }, { timeoutMs: LIST_MS });
    if (isRecord(result.error)) throw rejoin(fault(result));
    if (!Array.isArray(result.contacts)) throw new ShipGangError("unavailable", "the relay did not list its contacts");
    const contacts: unknown[] = result.contacts;
    return contacts.filter(isContact).map(c => Object.assign(c, { address: addressOf(route, c.address, true), route, open: true, folder: undefined }));
  }

  // The relay's contacts, or none and why: a relay that is away never holds up this machine's.
  async #relaySide(look?: Look): Promise<{ contacts: Listed[]; problems: string[] }> {
    try {
      return { contacts: await (look ? this.#far(look) : this.#relayContacts()), problems: [] };
    } catch (e) {
      const where = this.#relay.where === undefined ? "" : " at " + this.#relay.where;
      return { contacts: [], problems: ["The relay" + where + ": " + (e instanceof Error ? e.message : String(e)) + "; other machines were not asked"] };
    }
  }

  async list(): Promise<{ contacts: Listed[]; problems: string[] }> {
    const [here, there] = await Promise.all([this.#machine.list(), this.#relaySide()]);
    return { contacts: [...here, ...there.contacts], problems: there.problems };
  }

  async route(address: string): Promise<{ route: Route; address: string }> {
    const split = splitAddress(address);
    if (!split) throw new ShipGangError("invalid", "this is not an address from list: " + address);
    if (!split.relay) return { route: this.#machine.route(split.route), address: split.address };
    const route = await this.#relay.route();
    if (!route) throw new ShipGangError("unavailable", "this app has no relay to reach " + address + "; nothing was sent");
    if (route.id !== split.route) {
      throw new ShipGangError("unavailable", "This went through another relay than the one this app's join file names now; nothing was sent. Put that join file back to reach it.");
    }
    return { route, address: split.address };
  }

  // This machine is asked first and alone; the relay only for an address of its own, name@machine, or to say who is elsewhere.
  // A contact goes by its address, and by its id only once that address is gone: a group may share the receiver's name and id.
  async address(to: Target, signal?: AbortSignal): Promise<string> {
    const look: Look = {};
    try {
      return await this.#address(to, look, signal);
    } catch (e) {
      // A live receiver on a busy machine sometimes answers hello late, so the silent ones get longer before nobody is the answer.
      if (!(e instanceof Nobody) || !look.seen?.heard.files.length) throw e;
      return this.#address(to, look, signal);
    }
  }

  async #here(look: Look, signal?: AbortSignal): Promise<Listed[]> {
    // Set only by the first pass, which looks here once.
    const seen = look.seen ? await this.#machine.again(look.seen, signal) : await this.#machine.look();
    look.seen = seen;
    return seen.listed;
  }

  #far(look: Look): Promise<Listed[]> {
    look.far ??= this.#relayContacts();
    return look.far;
  }

  async #address(to: Target, look: Look, signal?: AbortSignal): Promise<string> {
    if (typeof to === "string" && isId(to)) return this.#byId(to, look, signal);
    const wanted = typeof to === "string" ? to : to.address;
    const split = splitAddress(wanted);
    let here: Listed[] | undefined;
    if (split) {
      const side = split.relay ? await this.#far(look) : (here = await this.#here(look, signal));
      const found = side.find(c => c.address === wanted);
      if (found) return this.#opened(found, signal);
    }
    if (typeof to !== "string" && to.id !== undefined) return this.#byId(to.id, look, signal, here);
    if (typeof to !== "string" || split) throw notOpen(typeof to === "string" ? to : to.name);
    return this.#byName(to, look, signal);
  }

  async #byName(to: string, look: Look, signal?: AbortSignal): Promise<string> {
    const here = await this.#here(look, signal);
    const named = here.filter(c => c.name === to);
    if (named.length > 1) {
      throw new ShipGangError("invalid", "More than one contact is named " + JSON.stringify(to) + ": " + named.map(quoted).join(", ")
        + ". Pass its contact from list(); or close one of them, or give it another name.");
    }
    const [one] = named;
    if (one) return this.#opened(one, signal);
    if (look.seen?.heard.silent.includes(to)) {
      throw new Nobody("unavailable", JSON.stringify(to) + " is open but does not answer (it may be suspended); nothing was sent.");
    }
    const there = await this.#relaySide(look);
    const mine = this.#relay.machine;
    const local = mine !== undefined && to.endsWith("@" + mine) ? here.filter(c => c.name === to.slice(0, -mine.length - 1)) : [];
    if (local.length === 1 && local[0]) return this.#opened(local[0], signal);
    const far = there.contacts.find(c => c.name === to);
    if (far) return far.address;
    // Two of one name on one machine are listed as name~ab12@machine, so name@machine alone names both.
    const twins = to.includes("@") ? there.contacts.filter(c => c.name.replace(/~[^@]*(?=@[^@]*$)/, "") === to) : [];
    if (twins.length > 1) {
      throw new ShipGangError("invalid", "More than one contact is named " + JSON.stringify(to) + ": " + twins.map(quoted).join(", ")
        + ". Pass its contact from list(); the mark after ~ changes at every start, so give one of them another name.");
    }
    if (twins[0]) return twins[0].address;
    const elsewhere = there.contacts.filter(c => baseName(c.name) === to).map(c => c.name);
    if (elsewhere.length > 0) {
      const marked = elsewhere.some(n => n.includes("~")) ? " Two there have this name, and the mark after ~ changes at every start: give one of them another name." : "";
      throw new Nobody("unavailable", "No " + JSON.stringify(to) + " is open on this machine. On other machines: "
        + elsewhere.map(n => JSON.stringify(n)).join(", ") + "." + marked);
    }
    const open = [...new Set([...here, ...there.contacts].map(c => JSON.stringify(c.name)))].join(", ") || "none";
    const quiet = look.seen?.heard.silent.length ?? 0;
    const more = quiet === 0 ? "" : " " + quiet + " other program" + (quiet === 1 ? "" : "s") + " did not answer.";
    throw notOpen(to, there.problems.map(p => " " + p + ".").join("") + " Open now: " + open + "." + more, there.problems.length === 0);
  }

  // Only the receiver the id was made from, so a later session of another receiver with the same name is never reached.
  async #byId(id: string, look: Look, signal?: AbortSignal, here?: Listed[]): Promise<string> {
    const same = (here ?? await this.#here(look, signal)).filter(c => c.id === id);
    if (same.length > 1) throw new ShipGangError("invalid", "More than one contact has the id " + id + ": " + same.map(quoted).join(", ") + ". Pass its contact from list().");
    if (same[0]) return this.#opened(same[0], signal);
    throw new Nobody("unavailable", "The contact " + id + " is not open on this machine (it may be closed or suspended); nothing was sent.");
  }

  // A receiver that asks for pairing shows only its own name until it is paired; after that its contact of that name is used.
  async #opened(contact: Listed, signal?: AbortSignal): Promise<string> {
    if (contact.open) return contact.address;
    const split = splitAddress(contact.address);
    const receiver = split && (await this.#machine.refresh()).find(r => r.receiver === split.route);
    if (!receiver) throw notOpen(contact.name);
    await this.#machine.pair(receiver, signal);
    const same = (await this.#machine.list()).filter(c => c.route.id === receiver.receiver && c.open && c.name === contact.name);
    if (same.length !== 1 || !same[0]) throw new ShipGangError("unavailable", contact.name + " lists no contact of its own name");
    return same[0].address;
  }
}
