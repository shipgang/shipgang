// The relay's own machine left: the relay waits a while for the machines it took out to ask once more and hear it.
const TELL_MS = 60_000;
// The last answer is still on its way.
const TOLD_MS = 2000;

export class Telling {
  private readonly untold = new Set<string>();
  private readonly out = new Set<string>();
  private toldAt = 0;
  private until = 0;
  /** hashes: of the keys taken out. */
  start(hashes: string[], now: number) {
    for (const h of hashes) { this.untold.add(h); this.out.add(h); }
    this.until = now + TELL_MS;
  }
  /** Whether it is out because the relay's machine left. */
  heard(hash: string) {
    if (this.untold.delete(hash)) this.toldAt = Date.now();
    return this.out.has(hash);
  }
  going(now: number) { return now < this.until && (this.untold.size > 0 || now - this.toldAt < TOLD_MS); }
}
