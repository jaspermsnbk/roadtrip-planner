import { Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { disabled, form, FormField, maxLength } from '@angular/forms/signals';
import { COST_CATEGORIES, TRIP_LIMITS, type CostCategory } from '@roadtrip/core';
import { Button } from '../../ui/button';
import { InputNumber } from '../../ui/input-number';
import { InputText } from '../../ui/input-text';
import { Select } from '../../ui/select';
import { TripStore } from '../trips/trip-store';
import { formatMoney } from './money';

const CATEGORY_NAMES: Record<CostCategory, string> = {
  lodging: 'Lodging',
  activity: 'Activity',
  food: 'Food',
  parking: 'Parking',
  other: 'Other',
};

interface Entry {
  stopId: string;
  category: string;
  amount: number | null;
  label: string;
}

const EMPTY: Entry = { stopId: '', category: 'lodging', amount: null, label: '' };

/** Lodging and other costs entered by hand, each at a stop. */
@Component({
  selector: 'app-stop-costs',
  imports: [Button, FormField, InputNumber, InputText, Select],
  host: { class: 'flex flex-col gap-2' },
  template: `
    <h3 class="font-semibold">Lodging and stop costs</h3>
    @if (entries().length) {
      <ul aria-label="Entered costs" class="flex flex-col gap-2">
        @for (entry of entries(); track entry.id) {
          <li class="flex flex-wrap items-center justify-between gap-2">
            <span class="min-w-0 break-words">{{ entry.text }}</span>
            <span class="flex gap-1">
              <app-button
                label="Edit"
                variant="secondary"
                [ariaLabel]="'Edit ' + entry.text"
                (pressed)="edit(entry.stopId, entry.id)"
              />
              <app-button
                label="Remove"
                variant="secondary"
                [ariaLabel]="'Remove ' + entry.text"
                (pressed)="remove(entry.stopId, entry.id)"
              />
            </span>
          </li>
        }
      </ul>
    }
    @if (stops().length) {
      <form class="flex flex-col gap-2" novalidate (submit)="save($event)">
        <app-select label="At stop" [options]="stops()" [formField]="fields.stopId" />
        <app-select label="Category" [options]="categories" [formField]="fields.category" />
        <app-input-number
          #amount
          label="Amount"
          [value]="model().amount"
          [error]="error()"
          (valueChange)="setAmount($event)"
        />
        <app-input-text label="Description (optional)" [formField]="fields.label" />
        <div class="flex gap-2">
          <app-button type="submit" [label]="editing() ? 'Save cost' : 'Add cost'" />
          @if (editing()) {
            <app-button label="Cancel" variant="secondary" (pressed)="cancel()" />
          }
        </div>
      </form>
    } @else {
      <p class="text-muted-color">Add a stop to enter costs.</p>
    }
  `,
})
export class StopCosts {
  private readonly store = inject(TripStore);
  private readonly amountField = viewChild('amount', { read: ElementRef<HTMLElement> });

  protected readonly categories = COST_CATEGORIES.map((value) => ({
    value,
    label: CATEGORY_NAMES[value],
  }));
  protected readonly model = signal<Entry>(EMPTY);
  protected readonly error = signal<string | null>(null);
  private readonly target = signal<{ stopId: string; costId: string } | null>(null);

  /** The cost being edited, unless it has gone meanwhile (removed, or another trip opened). */
  protected readonly editing = computed(() => {
    const target = this.target();
    const stop = this.store.trip()?.stops.find(({ id }) => id === target?.stopId);
    return stop?.costs.some(({ id }) => id === target?.costId) ? target : null;
  });

  protected readonly fields = form(this.model, (path) => {
    // A cost cannot move to another stop.
    disabled(path.stopId, () => !!this.editing());
    maxLength(path.label, TRIP_LIMITS.label);
  });

  protected readonly stops = computed(() =>
    (this.store.trip()?.stops ?? []).map((stop, i) => ({
      value: stop.id,
      label: `${i + 1}. ${stop.name}`,
    })),
  );

  protected readonly entries = computed(() => {
    const trip = this.store.trip();
    if (!trip) return [];
    return trip.stops.flatMap((stop) =>
      stop.costs.map((cost) => ({
        id: cost.id,
        stopId: stop.id,
        text: [
          `${CATEGORY_NAMES[cost.category]} ${formatMoney(cost.amount, trip.settings.currency)}`,
          stop.name,
          ...(cost.label ? [cost.label] : []),
        ].join(', '),
      })),
    );
  });

  protected setAmount(amount: number | null): void {
    this.model.update((entry) => ({ ...entry, amount }));
    this.error.set(null);
  }

  protected edit(stopId: string, costId: string): void {
    const cost = this.store
      .trip()
      ?.stops.find(({ id }) => id === stopId)
      ?.costs.find(({ id }) => id === costId);
    if (!cost) return;
    this.target.set({ stopId, costId });
    this.model.set({
      stopId,
      category: cost.category,
      amount: cost.amount,
      label: cost.label ?? '',
    });
    this.error.set(null);
    this.focusAmount();
  }

  protected remove(stopId: string, costId: string): void {
    if (this.target()?.costId === costId) this.reset();
    this.store.removeCost(stopId, costId);
    // The pressed button is gone: keep the focus in this section.
    this.focusAmount();
  }

  protected save(event: Event): void {
    event.preventDefault();
    const { stopId, category, amount, label } = this.model();
    if (amount === null || amount < 0 || amount > TRIP_LIMITS.amount) {
      this.error.set('Enter an amount of 0 or more.');
      this.focusAmount();
      return;
    }
    const cost = {
      category: category as CostCategory,
      amount,
      label: label.trim().slice(0, TRIP_LIMITS.label) || undefined,
    };
    const editing = this.editing();
    if (editing) {
      this.store.updateCost(editing.stopId, editing.costId, cost);
    } else {
      // An unset or removed choice shows as the first stop, so it means that one.
      const stops = this.stops();
      const at = stops.some(({ value }) => value === stopId) ? stopId : stops[0].value;
      this.store.addCost(at, cost);
    }
    this.reset();
  }

  protected cancel(): void {
    this.reset();
    // The Cancel button is gone.
    this.focusAmount();
  }

  private reset(): void {
    // Keeps the stop and category, for entering several in a row.
    this.target.set(null);
    this.model.update(({ stopId, category }) => ({ ...EMPTY, stopId, category }));
    this.error.set(null);
  }

  private focusAmount(): void {
    this.amountField()?.nativeElement.querySelector('input')?.focus();
  }
}
