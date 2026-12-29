import { computed, DOCUMENT, DestroyRef, inject, Service, signal } from '@angular/core';
import { createId, parseVehicle, type Vehicle, type VehicleDraft } from '@roadtrip/core';

export const VEHICLES_KEY = 'roadtrip:vehicles';

/** A vehicle of this browser that is saved to one user's account (T41). */
export interface VehicleLink {
  /** `Account.id` of whose account. Nothing is ever sent for anyone else. */
  readonly user: string;
  /** The server's revision when last in step; null until the account has the vehicle. */
  readonly revision: string | null;
  /** `vehicleContent` when last in step: differing from it means changes to send. */
  readonly base: string | null;
  /** What was last sent, to know it again if the answer was lost. */
  readonly sent: string | null;
  /**
   * Set while its removal from the account waits to be sent: the revision the user saw when asking,
   * or '' if the account had not confirmed one.
   */
  readonly removed?: string;
}

/** Something the user has to be told, kept until dismissed. */
export interface VehicleNotice {
  readonly id: string;
  readonly user: string;
  readonly text: string;
}

export interface Garage {
  readonly vehicles: readonly Vehicle[];
  /** Undefined until a choice is made; null when the choice is no vehicle. */
  readonly selectedId: string | null | undefined;
  /** Entries this version cannot read (from a newer one), written back untouched. */
  readonly unknown: readonly unknown[];
  readonly links: Readonly<Record<string, VehicleLink>>;
  readonly notices: readonly VehicleNotice[];
}

const EMPTY: Garage = {
  vehicles: [],
  selectedId: undefined,
  unknown: [],
  links: {},
  notices: [],
};

/** A vehicle as text, the same for the same vehicle wherever it was read. */
export const vehicleContent = (vehicle: Vehicle) => JSON.stringify(parseVehicle(vehicle));

function read(text: string | null): Garage {
  let data: unknown;
  try {
    data = JSON.parse(text ?? 'null');
  } catch {
    return EMPTY;
  }
  const { vehicles, selectedId, links, notices } = (data ?? {}) as Record<string, unknown>;
  const known: Vehicle[] = [];
  const unknown: unknown[] = [];
  for (const entry of Array.isArray(vehicles) ? vehicles : []) {
    try {
      known.push(parseVehicle(entry));
    } catch {
      unknown.push(entry);
    }
  }
  const text_ = (field: unknown) => field === null || typeof field === 'string';
  return {
    vehicles: known,
    selectedId: typeof selectedId === 'string' || selectedId === null ? selectedId : undefined,
    unknown,
    links: Object.fromEntries(
      Object.entries((links ?? {}) as Record<string, VehicleLink>).filter(
        ([, link]) =>
          typeof link?.user === 'string' && [link.revision, link.base, link.sent].every(text_),
      ),
    ),
    notices: (Array.isArray(notices) ? (notices as VehicleNotice[]) : []).filter((notice) =>
      [notice?.id, notice?.user, notice?.text].every((field) => typeof field === 'string'),
    ),
  };
}

function write({ vehicles, selectedId, unknown, links, notices }: Garage): string {
  return JSON.stringify({
    vehicles: [...vehicles, ...unknown],
    selectedId,
    ...(Object.keys(links).length ? { links } : {}),
    ...(notices.length ? { notices } : {}),
  });
}

/**
 * The vehicles saved in this browser and the one in use. They belong to the traveler, not to a
 * trip, so they are not part of trip files or share links. Which of them are saved to an account is
 * kept with them, so that a vehicle and its link never disagree.
 */
@Service()
export class VehicleStore {
  private readonly view = inject(DOCUMENT).defaultView;
  private readonly garage = signal<Garage>(this.load(EMPTY));
  private readonly failedState = signal(false);

  readonly vehicles = computed(() => this.garage().vehicles);
  readonly links = computed(() => this.garage().links);
  readonly notices = computed(() => this.garage().notices);
  /** The vehicle in use, or null. */
  readonly selected = computed(() => {
    const { vehicles, selectedId } = this.garage();
    return vehicles.find(({ id }) => id === selectedId) ?? null;
  });
  /** True when the last change could not be saved, so a reload would lose it. */
  readonly failed = this.failedState.asReadonly();

  constructor() {
    // Another tab's changes.
    const changed = ({ key }: StorageEvent) => {
      if (key === VEHICLES_KEY || key === null) this.garage.set(this.load(EMPTY));
    };
    this.view?.addEventListener('storage', changed);
    inject(DestroyRef).onDestroy(() => this.view?.removeEventListener('storage', changed));
  }

  /** Adds a vehicle, or replaces the one with `id`, and selects it. Throws `TripDataError`. */
  save(draft: VehicleDraft, id?: string): Vehicle {
    const vehicle = parseVehicle({ ...draft, id: id ?? createId() });
    this.update(({ vehicles }) => ({
      vehicles: vehicles.some((v) => v.id === vehicle.id)
        ? vehicles.map((v) => (v.id === vehicle.id ? vehicle : v))
        : [...vehicles, vehicle],
      selectedId: vehicle.id,
    }));
    return vehicle;
  }

  select(id: string | null): void {
    this.update(() => ({ selectedId: id }));
  }

  /**
   * Deletes a vehicle. With `fromAccount`, the account it is saved to loses it too, once that can
   * be sent; without, only this browser's copy and its link go.
   */
  remove(id: string, fromAccount = false): void {
    this.update(({ vehicles, selectedId, links }) => {
      const { [id]: link, ...rest } = links;
      // One never sent is not in the account to remove.
      const pending = fromAccount && link && (link.revision !== null || link.sent !== null);
      return {
        vehicles: vehicles.filter((vehicle) => vehicle.id !== id),
        // Deleting is no choice of "no vehicle": the next in line may be taken.
        selectedId: selectedId === id ? undefined : selectedId,
        links: pending ? { ...rest, [id]: { ...link, removed: link.revision ?? '' } } : rest,
      };
    });
  }

  /**
   * Reads the stored vehicles, applies `edit` and saves. Returns false if the browser would not
   * keep the result, which then lasts only as long as the page.
   */
  update(edit: (garage: Garage) => Partial<Garage>): boolean {
    // After a failed write, what is in memory is newer than what is stored.
    const current = this.failedState() ? this.garage() : this.load(this.garage());
    const next = { ...current, ...edit(current) };
    const content = write(next);
    if (!this.failedState() && content === write(current)) {
      // Kept as it is in memory unless another tab changed it: reading again is no change.
      if (write(this.garage()) !== content) this.garage.set(current);
      return true;
    }
    this.garage.set(next);
    try {
      this.view!.localStorage.setItem(VEHICLES_KEY, content);
      this.failedState.set(false);
    } catch {
      this.failedState.set(true);
    }
    return !this.failedState();
  }

  /** After `user`'s account data was deleted: the vehicles stay here, no longer linked. */
  forgetAccount(user: string): void {
    this.update(({ links, notices }) => ({
      links: Object.fromEntries(Object.entries(links).filter(([, link]) => link.user !== user)),
      notices: notices.filter((notice) => notice.user !== user),
    }));
  }

  private load(fallback: Garage): Garage {
    try {
      return read(this.view?.localStorage.getItem(VEHICLES_KEY) ?? null);
    } catch {
      return fallback;
    }
  }
}
