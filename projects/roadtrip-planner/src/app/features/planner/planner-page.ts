import { CdkScrollable } from '@angular/cdk/scrolling';
import { Component } from '@angular/core';
import { MapContext } from '../../map/map-context';
import { CostsPanel } from '../costs/costs-panel';
import { DailyLegsPanel } from '../daily-legs/daily-legs-panel';
import { DiscoveryPanel } from '../discovery/discovery-panel';
import { HandoffPanel } from '../handoff/handoff-panel';
import { OfflinePanel } from '../offline/offline-panel';
import { RoutePanel } from '../route-builder/route-panel';
import { SharePanel } from '../share/share-panel';
import { TripSwitcher } from '../trips/trip-switcher';
import { VehiclePanel } from '../vehicles/vehicle-panel';
import { TripMap } from './trip-map';

/** Layout only. Features fill their own slot component; they should not need to edit this. */
@Component({
  selector: 'app-planner-page',
  imports: [
    CdkScrollable,
    CostsPanel,
    DailyLegsPanel,
    DiscoveryPanel,
    HandoffPanel,
    OfflinePanel,
    RoutePanel,
    SharePanel,
    TripMap,
    TripSwitcher,
    VehiclePanel,
  ],
  providers: [MapContext],
  host: { class: 'flex h-full flex-col md:flex-row' },
  template: `
    <h1 class="sr-only">Trip planner</h1>
    <!-- cdkScrollable: dragging a stop to an edge scrolls a long list. -->
    <div
      cdkScrollable
      class="border-surface min-h-0 flex-1 overflow-y-auto md:w-96 md:flex-none md:border-r"
      role="region"
      aria-label="Trip details"
      tabindex="0"
    >
      <app-trip-switcher />
      <app-route-panel />
      <app-daily-legs-panel />
      <app-costs-panel />
      <app-discovery-panel />
      <app-vehicle-panel />
      <app-handoff-panel />
      <app-share-panel />
      <app-offline-panel />
    </div>
    <app-trip-map class="h-[45%] md:h-auto md:flex-1" />
  `,
})
export default class PlannerPage {}
