/** Holds the latest save until typing pauses, so that not every keystroke is a stored change. */
export class DeferredSave {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private save: (() => void) | null = null;

  schedule(save: () => void, delayMs = 500): void {
    this.cancel();
    this.save = save;
    this.timer = setTimeout(() => this.flush(), delayMs);
  }

  /** Runs the waiting save, if there is one. */
  flush(): void {
    const save = this.save;
    this.cancel();
    save?.();
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.save = null;
  }
}
