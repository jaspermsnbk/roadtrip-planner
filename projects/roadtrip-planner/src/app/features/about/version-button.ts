import { Component, inject, signal } from '@angular/core';
import { Button } from '../../ui/button';
import { Dialog } from '../../ui/dialog';
import { Versions } from './versions';

/** The build under the app's title. Opens the versions of every deployed service, for bug reports. */
@Component({
  selector: 'app-version-button',
  imports: [Button, Dialog],
  host: { class: 'print:hidden' },
  template: `
    <button
      type="button"
      class="text-muted-color block min-h-6 text-xs underline"
      aria-haspopup="dialog"
      (click)="open()"
    >
      {{ versions.web() ?? 'Versions' }}
    </button>
    <app-dialog [(visible)]="visible" header="Versions">
      <ul class="mb-4 space-y-1">
        @for (service of versions.services(); track service.name) {
          <li>
            {{ service.name }}:
            <code>{{ service.version ?? 'unavailable' }}</code>
          </li>
        }
      </ul>
      <p class="text-muted-color mb-4 text-sm">
        <code>sha-…</code> is the commit the service was built from; <code>dev</code> is a build
        outside a release image.
      </p>
      <app-button label="Close" variant="secondary" (pressed)="visible.set(false)" />
    </app-dialog>
  `,
})
export class VersionButton {
  protected readonly versions = inject(Versions);
  protected readonly visible = signal(false);

  protected open(): void {
    void this.versions.refresh();
    this.visible.set(true);
  }
}
