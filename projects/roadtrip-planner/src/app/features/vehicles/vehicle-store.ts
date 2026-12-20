import { computed, DOCUMENT, DestroyRef, inject, Service, signal } from '@angular/core';
import { createId, parseVehicle, type Vehicle } from '@roadtrip/core';

export const VEHICLES_KEY = 'roadtrip:vehicles';

export type VehicleDraft = Omit<Vehicle, 'id'>;

interface Garage {
  readonly vehicles: readonly Vehicle[];
  readonly selectedId: string | null;
  /** Entries this version cannot read (from a newer one), written back untouched. */
  readonly unknown: readonly unknown[];
}

const EMPTY: Garage = { vehicles: [], selectedId: null, unknown: [] };

function read(text: string | null): Garage {
  let data: unknown;
  try {
    data = JSON.parse(text ?? 'null');
  } catch {
    return EMPTY;
  }
  const { vehicles, selectedId } = (data ?? {}) as Record<string, unknown>;
  const known: Vehicle[] = [];
  const unknown: unknown[] = [];
  for (const entry of Array.isArray(vehicles) ? vehicles : []) {
    try {
      known.push(parseVehicle(entry));
    } catch {
      unknown.push(entry);
    }
  }
  return {
    vehicles: known,
    selectedId: typeof selectedId === 'string' ? selectedId : null,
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
    }));
    return vehicle;
  }

  select(id: string | null): void {
    this.change(() => ({ selectedId: id }));
  }

  remove(id: string): void {
    this.change(({ vehicles, selectedId }) => ({
      vehicles: vehicles.filter((vehicle) => vehicle.id !== id),
      selectedId: selectedId === id ? null : selectedId,
    }));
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
    const { vehicles, selectedId, unknown } = this.garage();
    try {
      this.view!.localStorage.setItem(
        VEHICLES_KEY,
        JSON.stringify({ vehicles: [...vehicles, ...unknown], selectedId }),
      );
      this.failedState.set(false);
    } catch {
      this.failedState.set(true);
    }
  }
}
