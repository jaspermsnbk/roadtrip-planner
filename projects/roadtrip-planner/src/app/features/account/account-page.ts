import {
  Component,
  DOCUMENT,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
  effect,
  untracked,
} from '@angular/core';
import { Button } from '../../ui/button';
import { Dialog } from '../../ui/dialog';
import { describeProblem } from '../trips/messages';
import { TripStore } from '../trips/trip-store';
import { VehicleSync, type AccountVehicle } from '../vehicles/vehicle-sync';
import { AccountError } from './account-links';
import { AccountSync, type AccountTrip } from './account-sync';
import { Session } from './session';

/** What a confirmation is about: one account trip or vehicle, or everything. */
type Choice =
  | { readonly trip: AccountTrip }
  | { readonly vehicle: AccountVehicle }
  | { readonly all: readonly AccountTrip[]; readonly vehicles: readonly AccountVehicle[] };
/** And whose: only that user's data may be deleted by it. */
type Deletion = Choice & { readonly user: string };

/** Who is signed in, switching account, and the data the server holds for them (T38, T41). */
@Component({
  selector: 'app-account-page',
  imports: [Button, Dialog],
  host: { class: 'mx-auto block max-w-2xl p-4' },
  template: `
    <h1 #heading tabindex="-1" class="mb-2 text-xl font-semibold">Account</h1>

    @if (!session.server) {
      <p>Accounts are not available here. Your trips are saved in this browser.</p>
    } @else if (session.user(); as user) {
      <dl class="mb-2 grid grid-cols-[auto_1fr] gap-x-3 break-words">
        <dt class="font-medium">Name</dt>
        <dd class="min-w-0">{{ user.name || 'Not given' }}</dd>
        <dt class="font-medium">Email</dt>
        <dd class="min-w-0">{{ user.email || 'Not given' }}</dd>
      </dl>
      <p class="text-muted-color mb-4 text-sm">
        These come from your sign-in provider and cannot be changed here.
      </p>

      <h2 class="mb-2 font-semibold">Switch account</h2>
      @if (session.signOutUrl) {
        <p class="mb-2 text-sm">
          Only one account can be signed in at a time. Sign out, then sign in as someone else. If
          your sign-in provider signs you straight back in, sign out there too.
        </p>
        <p class="mb-2"><a class="underline" [href]="session.signOutUrl">Sign out</a></p>
      } @else {
        <p class="mb-2 text-sm">
          Switching accounts is not available: this site has no sign-out address set.
        </p>
      }
      <p class="mb-4 text-sm">
        Trips in this browser stay here after switching, and whoever uses this browser can see them.
        Nothing of one account is uploaded to another.
      </p>

      <h2 class="mb-2 font-semibold">Your account data</h2>
      <p role="status" class="text-sm">{{ message() }}</p>
      @if (problem()) {
        <p role="alert" class="mb-2 text-sm text-red-700">{{ problem() }}</p>
      }
      @if (account.trips(); as trips) {
        @if (account.usage(); as usage) {
          <p class="mb-2 text-sm">
            Storage used: {{ size(usage.usedBytes) }} of {{ size(usage.maxBytes) }}.
          </p>
        }
        @if (trips.length) {
          <ul aria-label="Trips in your account">
            @for (trip of trips; track trip.id) {
              <li class="border-surface flex flex-wrap items-center gap-2 border-t py-3">
                <div class="min-w-0 flex-1">
                  <h3 class="font-semibold break-words">{{ trip.name }}</h3>
                  <p class="text-muted-color text-sm">
                    {{ trip.stopCount }} {{ trip.stopCount === 1 ? 'stop' : 'stops' }}
                  </p>
                </div>
                <app-button
                  label="Delete"
                  variant="secondary"
                  [ariaLabel]="'Delete ' + trip.name + ' from your account'"
                  (pressed)="confirm({ trip })"
                />
              </li>
            }
          </ul>
        } @else {
          <p class="mb-2 text-sm">There are no trips in your account.</p>
        }
        @if (vehicles.remote(); as saved) {
          @if (saved.length) {
            <ul aria-label="Vehicles in your account" class="mt-2">
              @for (vehicle of saved; track vehicle.id) {
                <li class="border-surface flex flex-wrap items-center gap-2 border-t py-3">
                  <h3 class="min-w-0 flex-1 font-semibold break-words">{{ vehicle.name }}</h3>
                  <app-button
                    label="Delete"
                    variant="secondary"
                    [ariaLabel]="'Delete vehicle ' + vehicle.name + ' from your account'"
                    (pressed)="confirm({ vehicle })"
                  />
                </li>
              }
            </ul>
          } @else {
            <p class="mb-2 text-sm">There are no vehicles in your account.</p>
          }
        }
        <div class="border-surface flex flex-wrap gap-2 border-t pt-3">
          @if (trips.length || vehicles.remote()?.length) {
            <app-button label="Download account data" (pressed)="download()" />
          }
          <app-button
            label="Delete all account data"
            variant="secondary"
            (pressed)="confirm({ all: trips, vehicles: vehicles.remote() ?? [] })"
          />
        </div>
        @if (trips.length) {
          <p class="text-muted-color mt-2 text-sm">
            Import the downloaded file on the Trips page to get the trips back. Vehicles are listed
            in the file but not imported.
          </p>
        }
      } @else {
        <p class="mb-2 text-sm">The list of trips in your account is not loaded yet.</p>
        <app-button label="Try again" variant="secondary" (pressed)="reload()" />
      }
    } @else if (session.status() === 'unknown') {
      <p class="mb-2">Who is signed in is not known yet. The server may be out of reach.</p>
      <app-button label="Try again" variant="secondary" (pressed)="reload()" />
    } @else {
      <p class="mb-2">
        {{
          session.status() === 'expired'
            ? 'You are signed out, or your session has ended.'
            : 'You are not signed in.'
        }}
        Trips in this browser are safe.
      </p>
      <app-button label="Sign in" (pressed)="signIn()" />
      @if (offline()) {
        <p role="alert" class="mt-2 text-sm">You are offline. Sign in once you are connected.</p>
      }
    }

    <app-dialog [header]="header()" [(visible)]="deleting">
      @if (target(); as target) {
        @if ('trip' in target) {
          <p class="mb-3 break-words">
            “{{ target.trip.name }}” will be deleted from your account. This cannot be undone.
          </p>
          <p class="mb-3">
            {{
              here().has(target.trip.id)
                ? 'The copy in this browser stays, no longer linked.'
                : 'This browser has no copy of it.'
            }}
            Other devices keep the copies they have.
          </p>
        } @else if ('vehicle' in target) {
          <p class="mb-3 break-words">
            “{{ target.vehicle.name }}” will be deleted from your account. This cannot be undone.
            Browsers that have a copy keep it, no longer linked.
          </p>
        } @else {
          <p class="mb-3">
            {{ target.all.length }} {{ target.all.length === 1 ? 'trip' : 'trips' }} and all your
            vehicles will be deleted from your account. This cannot be undone.
          </p>
          @if (target.all.length) {
            <ul class="mb-3 max-h-32 list-disc overflow-y-auto pl-5 break-words" tabindex="0">
              @for (trip of target.all; track trip.id) {
                <li>
                  {{ trip.name }}{{ here().has(trip.id) ? '' : ' (no copy in this browser)' }}
                </li>
              }
            </ul>
          }
          @if (target.vehicles.length) {
            <p class="font-medium">Vehicles</p>
            <ul class="mb-3 max-h-32 list-disc overflow-y-auto pl-5 break-words" tabindex="0">
              @for (vehicle of target.vehicles; track vehicle.id) {
                <li>{{ vehicle.name }}</li>
              }
            </ul>
          }
          <p class="mb-3">
            Copies in this browser and on other devices stay. A trip or vehicle that another device
            was asked to save but has not sent yet will still be uploaded when that device
            reconnects.
          </p>
          <p class="mb-3">
            Share links, API trips and trips edited together stop being tied to you, but keep
            working for anyone with their token or key.
          </p>
          <p class="mb-3">Your login at the sign-in provider is not deleted.</p>
        }
      }
      <div class="flex justify-end gap-2">
        <app-button label="Cancel" variant="secondary" (pressed)="deleting.set(false)" />
        <app-button label="Delete" (pressed)="delete()" />
      </div>
    </app-dialog>
  `,
})
export default class AccountPage {
  protected readonly session = inject(Session);
  protected readonly account = inject(AccountSync);
  private readonly store = inject(TripStore);
  protected readonly vehicles = inject(VehicleSync);
  private readonly document = inject(DOCUMENT);
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');

  protected readonly message = signal('');
  protected readonly problem = signal('');
  protected readonly offline = signal(false);
  protected readonly deleting = signal(false);
  protected readonly target = signal<Deletion | null>(null);
  protected readonly header = computed(() => {
    const target = this.target();
    return target && 'all' in target ? 'Delete all account data?' : 'Delete from account?';
  });
  /** Ids of the trips this browser has. */
  protected readonly here = computed(() => new Set(this.store.trips().map(({ id }) => id)));

  constructor() {
    const userId = computed(() => this.session.user()?.id);
    // What was asked, and answered, for one user is nothing to the next.
    effect(() => {
      userId();
      untracked(() => {
        this.deleting.set(false);
        this.target.set(null);
        this.message.set('');
        this.problem.set('');
      });
    });
    void this.account.refresh();
    void this.vehicles.refresh();
  }

  protected async reload(): Promise<void> {
    await this.session.refresh();
    await this.account.refresh();
    await this.vehicles.refresh();
  }

  protected signIn(): void {
    // A page load without a network would leave the app for the browser's error page.
    this.offline.set(!this.document.defaultView!.navigator.onLine);
    if (!this.offline()) this.session.signIn();
  }

  protected confirm(choice: Choice): void {
    const user = this.session.user()?.id;
    if (!user) return;
    this.target.set({ ...choice, user });
    this.deleting.set(true);
  }

  protected delete(): Promise<void> {
    const target = this.target();
    this.deleting.set(false);
    if (!target) return Promise.resolve();
    return this.attempt(async () => {
      // Should the user have changed before the dialog could close.
      if (target.user !== this.session.user()?.id) {
        throw new AccountError('You are no longer signed in as before. Nothing was changed.');
      }
      if ('trip' in target) {
        // The version the list showed when the dialog opened.
        await this.account.removeFromAccount(target.trip.id, target.trip.revision);
        this.message.set(`Deleted ${target.trip.name} from your account.`);
      } else if ('vehicle' in target) {
        const { id, revision, name } = target.vehicle;
        await this.vehicles.removeFromAccount(id, target.user, revision);
        this.message.set(`Deleted ${name} from your account.`);
      } else {
        await this.account.removeAll(target.user);
        this.message.set('Deleted all your account data.');
      }
      // The storage used and what is listed have changed.
      void this.account.refresh();
      void this.vehicles.refresh();
      // The button that was pressed may be gone.
      this.heading().nativeElement.focus();
    });
  }

  protected download(): Promise<void> {
    return this.attempt(async () => {
      const content = await this.account.download();
      const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
      const link = this.document.createElement('a');
      link.href = url;
      link.download = 'account.roadtrips.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url));
      this.message.set('Downloaded your account data.');
    });
  }

  protected size(bytes: number): string {
    return bytes < 1_000_000
      ? `${Math.ceil(bytes / 1000)} kB`
      : `${(bytes / 1_000_000).toFixed(1)} MB`;
  }

  private async attempt(action: () => Promise<void>): Promise<void> {
    this.message.set('');
    this.problem.set('');
    try {
      await action();
    } catch (error) {
      this.problem.set(describeProblem(error));
    }
  }
}
