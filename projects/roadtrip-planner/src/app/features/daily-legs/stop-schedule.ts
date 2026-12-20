import { Component, input } from '@angular/core';

/** Slot owned by T05. T04 renders one inside each stop-list item, above the stop details. */
@Component({ selector: 'app-stop-schedule', template: '' })
export class StopSchedule {
  readonly stopId = input.required<string>();
}
