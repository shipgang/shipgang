import { sha256Hex, ShipGangError, type Receive, type Scope } from "./protocol.ts";
import type { Caller, Listed } from "./host-types.ts";

export interface Instance {
  key: string;
  member: string;
  instance: string;
  name: string;
  // What the receiver's party calls itself, as a claim records it, so an end nobody claimed names it the same way.
  callerName: string;
  group?: string;
  abilities: ReadonlySet<string>;
  seen: number;
  address: string;
  groupAddress?: string;
}

export interface Target { scope: Scope; member: string; instances: Instance[] }
interface Offer { id: string; member: string; instance: string; round: number }

const keyOf = (member: string, instance: string) => member + "\0" + instance;
// Beyond this one member's receivers would make a list answer too big for any client to read.
const INSTANCES_MAX = 256;

// Who is collecting now, and what was offered to whom. Kept in memory: receivers call again within a hold,
// and an address is derived from the epoch, so it is the same after a restart and new after a lost store.
export class Receivers {
  readonly #epoch: string;
  #round = 0;
  readonly #live = new Map<string, Instance>();
  readonly #count = new Map<string, number>();
  readonly #offers = new Map<string, Offer>();
  readonly #offerOf = new Map<string, string>();
  readonly #offersOf = new Map<string, Set<string>>();

  constructor(epoch: string) {
    this.#epoch = epoch;
  }

  async #address(member: string, scope: Scope, key: string) {
    return (await sha256Hex([this.#epoch, member, scope, key].join("\0"))).slice(0, 32);
  }

  addressOf = (member: string, instance: string) => this.#address(member, "one", instance);

  async register(caller: Caller, request: Receive, now: number): Promise<Instance> {
    const key = keyOf(caller.from, request.instance);
    const known = this.#live.get(key);
    if (!known && (this.#count.get(caller.from) ?? 0) >= INSTANCES_MAX) {
      throw new ShipGangError("busy", "this member already has " + INSTANCES_MAX + " receivers open here; close one first");
    }
    const instance: Instance = {
      key, member: caller.from, instance: request.instance, name: request.name, callerName: caller.name, abilities: new Set(request.abilities), seen: now,
      address: known?.address ?? await this.addressOf(caller.from, request.instance),
      ...request.group !== undefined && { group: request.group, groupAddress: await this.#address(caller.from, "group", request.group) },
    };
    this.#live.set(key, instance);
    if (!known) this.#count.set(caller.from, (this.#count.get(caller.from) ?? 0) + 1);
    return instance;
  }

  get = (member: string, instance: string) => this.#live.get(keyOf(member, instance));
  all = () => [...this.#live.values()];
  remove(instance: Instance) {
    if (!this.#live.delete(instance.key)) return;
    const left = (this.#count.get(instance.member) ?? 1) - 1;
    if (left > 0) this.#count.set(instance.member, left);
    else this.#count.delete(instance.member);
  }
  serves = (instance: Instance, address: string) => instance.address === address || instance.groupAddress === address;

  resolve(address: string): Target | undefined {
    const instances = this.all().filter(i => this.serves(i, address));
    const [first] = instances;
    if (!first) return undefined;
    return { scope: first.address === address ? "one" : "group", member: first.member, instances };
  }

  listed(): Listed[] {
    const groups = new Map<string, Listed>();
    const ones: Listed[] = [];
    for (const i of this.all()) {
      const view = { instance: i.instance, ...i.group !== undefined && { group: i.group } };
      ones.push({ address: i.address, name: i.name, scope: "one", abilities: [...i.abilities], member: i.member, receivers: [view] });
      if (i.groupAddress === undefined || i.group === undefined) continue;
      const group = groups.get(i.groupAddress) ?? { address: i.groupAddress, name: i.group, scope: "group", abilities: [], member: i.member, receivers: [] };
      // A group can do what one of its programs can: a message goes to one that has what it needs.
      group.abilities = [...new Set([...group.abilities, ...i.abilities])];
      group.receivers.push(view);
      groups.set(i.groupAddress, group);
    }
    return [...ones, ...groups.values()];
  }

  // One offer per message and instance, the same at every call, so a receiver can tell a new message from an old one.
  offerFor = (id: string, instance: Instance) => this.#offerOf.get(id + "\0" + instance.key);

  keep(offer: string, id: string, member: string, instance: string) {
    this.#offers.set(offer, { id, member, instance, round: this.#round + 1 });
    this.#offerOf.set(id + "\0" + keyOf(member, instance), offer);
    this.#offersOf.set(id, (this.#offersOf.get(id) ?? new Set()).add(offer));
  }

  // A held receive can look many times; only its returned batch takes a turn.
  sent(messages: { offer: string }[]) {
    if (!messages.length) return;
    this.#round++;
    for (const message of messages) {
      const offer = this.#offers.get(message.offer);
      if (offer) offer.round = this.#round;
    }
  }

  offer = (token: string) => this.#offers.get(token);

  drop(id: string, keep?: string) {
    const tokens = this.#offersOf.get(id);
    for (const token of tokens ?? []) {
      const offer = this.#offers.get(token);
      if (!offer || token === keep) continue;
      this.#offers.delete(token);
      this.#offerOf.delete(id + "\0" + keyOf(offer.member, offer.instance));
      tokens?.delete(token);
    }
    if (tokens?.size === 0) this.#offersOf.delete(id);
  }
}
