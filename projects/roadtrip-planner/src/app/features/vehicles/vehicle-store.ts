import { computed, DOCUMENT, DestroyRef, inject, Service, signal } from '@angular/core';
import { createId, parseVehicle, type Vehicle, type VehicleDraft } from '@roadtrip/core';

export const VEHICLES_KEY = 'roadtrip:vehicles';

interface Garage {
  readonly vehicles: readonly Vehicle[];
  readonly selectedId: string | null;
  /**
   * True once the traveler has chosen, a vehicle or none. Until then the account may pick one for
   * them. Browsers from before this existed count as chosen if they had any vehicle: none was a
   * choice.
   */
  readonly chosen: boolean;
  /** Entries this version cannot read (from a newer one), written back untouched. */
  readonly unknown: readonly unknown[];
}

const EMPTY: Garage = { vehicles: [], selectedId: null, chosen: false, unknown: [] };

function read(text: string | null): Garage {
  let data: unknown;
  try {
    data = JSON.parse(text ?? 'null');
  } catch {
    return EMPTY;
  }
  const { vehicles, selectedId, chosen } = (data ?? {}) as Record<string, unknown>;
  const known: Vehicle[] = [];
  const unknown: unknown[] = [];
  for (const entry of Array.isArray(vehicles) ? vehicles : []) {
    try {
      known.push(parseVehicle(entry));
    } catch {
      unknown.push(entry);
    }
  }
  const id = typeof selectedId === 'string' ? selectedId : null;
  return {
    vehicles: known,
    selectedId: id,
    chosen: typeof chosen === 'boolean' ? chosen : id !== null || known.length > 0,
    unknown,
  };
}

/**
 * The vehicles saved in this browser and the one in use. They belong to the traveler, not to a
 * trip, so they are not part of trip files or share links.
 */
@Service()
export class VehicleStore {
  private readonly view = inject(DOCUMENT).defaultView;
  private readonly garage = signal<Garage>(this.load());
  private readonly failedState = signal(false);

  readonly vehicles = computed(() => this.garage().vehicles);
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
      if (key === VEHICLES_KEY || key === null) this.garage.set(this.load());
    };
    this.view?.addEventListener('storage', changed);
    inject(DestroyRef).onDestroy(() => this.view?.removeEventListener('storage', changed));
  }

  /** Adds a vehicle, or replaces the one with `id`, and selects it. Throws `TripDataError`. */
  save(draft: VehicleDraft, id?: string): Vehicle {
    const vehicle = parseVehicle({ ...draft, id: id ?? createId() });
    this.change(({ vehicles }) => ({
      vehicles: vehicles.some((v) => v.id === vehicle.id)
        ? vehicles.map((v) => (v.id === vehicle.id ? vehicle : v))
        : [...vehicles, vehicle],
      selectedId: vehicle.id,
      chosen: true,
    }));
    return vehicle;
  }

  select(id: string | null): void {
    this.change(() => ({ selectedId: id, chosen: true }));
  }

  remove(id: string): void {
    this.change(({ vehicles, selectedId, chosen }) => ({
      vehicles: vehicles.filter((vehicle) => vehicle.id !== id),
      selectedId: selectedId === id ? null : selectedId,
      chosen: chosen || selectedId === id,
    }));
  }

  /** Adds or replaces a vehicle that came from elsewhere, leaving the selection alone. */
  upsert(vehicle: Vehicle): void {
    this.change(({ vehicles }) => ({
      vehicles: vehicles.some((v) => v.id === vehicle.id)
        ? vehicles.map((v) => (v.id === vehicle.id ? vehicle : v))
        : [...vehicles, vehicle],
    }));
  }

  /** Removes vehicles that were brought in for someone else. A selection among them is undone. */
  discard(ids: readonly string[]): void {
    this.change(({ vehicles, selectedId, chosen }) => ({
      vehicles: vehicles.filter(({ id }) => !ids.includes(id)),
      selectedId: ids.includes(selectedId ?? '') ? null : selectedId,
      chosen: chosen && !ids.includes(selectedId ?? ''),
    }));
  }

  /** Selects a vehicle for a traveler who has not chosen. False if they have, or it is not here. */
  selectDefault(id: string): boolean {
    const { chosen, vehicles } = this.garage();
    if (chosen || !vehicles.some((vehicle) => vehicle.id === id)) return false;
    this.change(() => ({ selectedId: id, chosen: true }));
    return true;
  }

  private load(): Garage {
    try {
      return read(this.view?.localStorage.getItem(VEHICLES_KEY) ?? null);
    } catch {
      return EMPTY;
    }
  }

  private change(edit: (garage: Garage) => Partial<Garage>): void {
    this.garage.update((garage) => ({ ...garage, ...edit(garage) }));
    const { vehicles, selectedId, chosen, unknown } = this.garage();
    try {
      this.view!.localStorage.setItem(
        VEHICLES_KEY,
        JSON.stringify({ vehicles: [...vehicles, ...unknown], selectedId, chosen }),
      );
      this.failedState.set(false);
    } catch {
      this.failedState.set(true);
    }
  }
}
