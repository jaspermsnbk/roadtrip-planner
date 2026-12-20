import { Component, input } from '@angular/core';

/** Slot owned by T06. T04 renders one inside each stop-list item. */
@Component({ selector: 'app-stop-details', template: '' })
export class StopDetails {
  readonly stopId = input.required<string>();
}
