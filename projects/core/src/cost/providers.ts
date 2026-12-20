import type { LngLat } from '../model/geo';
import type { RouteResult } from '../model/route';
import { ProviderError } from '../providers/provider-error';
import type {
  FuelPrice,
  FuelPriceProvider,
  RequestOptions,
  TollEstimate,
  TollProvider,
} from '../providers/types';
import { FUEL_PRICES, TOLL_RATE } from './defaults';
import { fuelRegion } from './regions';
import { METERS_PER_MILE } from './estimate';

function throwIfAborted(options?: RequestOptions): void {
  if (options?.signal?.aborted) throw new ProviderError('aborted', 'Request aborted');
}

/** The bundled EIA regional averages. No network. */
export class RegionalFuelPriceProvider implements FuelPriceProvider {
  async getPrice(location: LngLat, options?: RequestOptions): Promise<FuelPrice> {
    throwIfAborted(options);
    const region = fuelRegion(location);
    const { name, pricePerGallon } = FUEL_PRICES.regions[region];
    const average = region === 'us' ? 'U.S. national average' : `${name} regional average`;
    return {
      pricePerGallon,
      currency: 'USD',
      estimated: true,
      source: `${average}, regular gasoline: ${FUEL_PRICES.source}`,
      asOf: FUEL_PRICES.asOf,
    };
  }
}

/**
 * Tolled distance times one bundled per-mile rate. The router's tolled distance can be far too long,
 * and real rates differ widely, so this is only a rough estimate.
 */
export class PerMileTollProvider implements TollProvider {
  async estimate(route: RouteResult, options?: RequestOptions): Promise<TollEstimate | null> {
    throwIfAborted(options);
    let tolledMeters = 0;
    for (const leg of route.legs) {
      if (!leg.hasTolls) continue;
      if (leg.tollDistanceMeters === undefined) return null;
      tolledMeters += leg.tollDistanceMeters;
    }
    return {
      amount: (tolledMeters / METERS_PER_MILE) * TOLL_RATE.dollarsPerMile,
      currency: 'USD',
      estimated: true,
      source: TOLL_RATE.source,
      asOf: TOLL_RATE.asOf,
    };
  }
}
