// The system freezes the app when it is left, unless "Keep running" is on.
// Two sides that already talk only pause then. Two that are looking for each
// other do not: the engine leaves one that is silent for ten seconds
// (`SILENCE_LIMIT` in native/wormhole-core/src/paired.rs), so whoever came
// meanwhile is gone, and only a new start is found.

const SILENT_MS = 8_000;
const BEAT_MS = 1_000;

export class FreezeWatch {
  /** Whether the app has been frozen for long since this began. */
  happened = false;
  private last = Date.now();
  private timer: number | undefined;

  constructor(private readonly thawed: () => void = () => undefined) {
    this.next();
  }

  private next(): void {
    this.timer = setTimeout(() => {
      this.check();
      this.next();
    }, BEAT_MS);
  }

  /** The same, asked before the next beat has told. */
  check(): boolean {
    const gap = Date.now() - this.last;
    this.last = Date.now();
    if (gap > SILENT_MS && !this.happened) {
      this.happened = true;
      this.thawed();
    }
    return this.happened;
  }

  stop(): void {
    clearTimeout(this.timer);
  }
}
