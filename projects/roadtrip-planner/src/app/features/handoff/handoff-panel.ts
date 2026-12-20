import { DOCUMENT } from '@angular/common';
import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  GOOGLE_MAPS_MAX_WAYPOINTS,
  GOOGLE_MAPS_MOBILE_BROWSER_MAX_WAYPOINTS,
  GPX_MIME_TYPE,
  KML_MIME_TYPE,
  dayWaypoints,
  exportFileName,
  navigationLinks,
  toGpx,
  toKml,
  type NavigationApp,
  type Schedule,
  type Trip,
} from '@roadtrip/core';
import { Button } from '../../ui/button';
import { Panel } from '../../ui/panel';
import { Toggle } from '../../ui/toggle';
import { ScheduleState } from '../daily-legs/schedule-state';
import { RouteState } from '../route-builder/route-state';
import { TripStore } from '../trips/trip-store';

interface AppLinks {
  readonly app: string;
  readonly links: readonly { readonly url: string; readonly label: string }[];
}

/** Planner slot: opens the route in a navigation app, downloads it, or prints it. */
@Component({
  selector: 'app-handoff-panel',
  imports: [Button, Panel, RouterLink, Toggle],
  template: `
    <app-panel heading="Navigate and export">
      @if (store.trip(); as trip) {
        <div class="flex flex-col gap-3 text-sm">
          @if (apps().length) {
            <app-toggle label="Shorter Google links, for a phone browser" [(checked)]="short" />
            @for (group of apps(); track group.app) {
              <div>
                <h3 class="font-semibold">{{ group.app }}</h3>
                <ul>
                  @for (link of group.links; track $index) {
                    <li>
                      <a
                        class="text-primary inline-block py-1 wrap-anywhere underline"
                        target="_blank"
                        rel="noopener noreferrer"
                        [href]="link.url"
                        >{{ link.label
                        }}<span class="sr-only"> in {{ group.app }} (opens in a new tab)</span></a
                      >
                    </li>
                  }
                </ul>
              </div>
            }
            <p class="text-muted-color">
              Days follow the plan under Days, suggested overnights included. Days with many stops
              are split into parts. Apple Maps links need iOS 18.4 or macOS 15.4 or later.
            </p>
          } @else {
            <p class="text-muted-color">Add at least two stops to open directions.</p>
          }
          @if (trip.stops.length) {
            <div class="flex flex-wrap gap-2">
              <app-button
                label="Download GPX"
                variant="secondary"
                (pressed)="download(trip, 'gpx')"
              />
              <app-button
                label="Download KML"
                variant="secondary"
                (pressed)="download(trip, 'kml')"
              />
            </div>
          }
          <a class="text-primary self-start py-1 underline" routerLink="/print"
            >Printable itinerary</a
          >
          <p role="status">{{ message() }}</p>
        </div>
      } @else {
        <p class="text-muted-color text-sm">
          {{ store.error() ? 'Export is not available.' : 'Loading…' }}
        </p>
      }
    </app-panel>
  `,
})
export class HandoffPanel {
  protected readonly store = inject(TripStore);
  private readonly routeState = inject(RouteState);
  private readonly document = inject(DOCUMENT);
  private readonly schedule = inject(ScheduleState);

  /** Starts on for touch screens, where a link may open in a browser with the lower limit. */
  protected readonly short = signal(
    this.document.defaultView?.matchMedia?.('(pointer: coarse)').matches ?? false,
  );
  /** Cleared by any change to the trip: what was downloaded no longer matches it. */
  protected readonly message = linkedSignal<Trip | null, string>({
    source: this.store.trip,
    computation: () => '',
  });

  protected readonly apps = computed<readonly AppLinks[]>(() => {
    const trip = this.store.trip();
    if (!trip || trip.stops.length < 2) return [];
    const google = this.short()
      ? GOOGLE_MAPS_MOBILE_BROWSER_MAX_WAYPOINTS
      : GOOGLE_MAPS_MAX_WAYPOINTS;
    const schedule = (!this.schedule.stale() && this.schedule.schedule()) || { days: [] };
    return [
      describe('Google Maps', 'google', trip, schedule, google),
      describe('Apple Maps', 'apple', trip, schedule),
    ];
  });

  protected download(trip: Trip, format: 'gpx' | 'kml'): void {
    const options = { geometry: this.routeState.route()?.geometry };
    const [content, type] =
      format === 'gpx'
        ? [toGpx(trip, options), GPX_MIME_TYPE]
        : [toKml(trip, options), KML_MIME_TYPE];
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = this.document.createElement('a');
    link.href = url;
    link.download = exportFileName(trip.name, format);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url));
    this.message.set(
      options.geometry || trip.stops.length < 2
        ? `Downloaded ${link.download}.`
        : `Downloaded ${link.download} with stops only: the route line is not available.`,
    );
  }
}

function describe(
  app: string,
  id: NavigationApp,
  { stops, settings }: Trip,
  schedule: Schedule,
  maxWaypoints?: number,
): AppLinks {
  const { points, dayEnds } = dayWaypoints(stops, schedule);
  const links = navigationLinks(id, points, {
    roundTrip: settings.roundTrip,
    dayEnds,
    maxWaypoints,
  });
  const days = links.at(-1)?.day ?? 0;
  return {
    app,
    links: links.map(({ url, day, part, parts, points }) => {
      const prefix = [days > 1 ? `Day ${day}` : '', parts > 1 ? `part ${part} of ${parts}` : '']
        .filter(Boolean)
        .join(', ');
      const drive = `${points[0].name} to ${points[points.length - 1].name}`;
      return { url, label: prefix ? `${prefix}: ${drive}` : drive };
    }),
  };
}
