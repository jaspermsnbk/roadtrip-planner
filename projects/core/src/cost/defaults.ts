/**
 * Bundled default prices. They are not live: update the numbers, `asOf` and the README together.
 */

/**
 * U.S. retail regular gasoline, dollars per US gallon including taxes, week of 2026-12-14.
 * U.S. Energy Information Administration, "Gasoline and Diesel Fuel Update", released 2026-12-15,
 * https://www.eia.gov/petroleum/gasdiesel/ (retrieved 2026-12-19).
 */
export const FUEL_PRICES = {
  source: 'U.S. Energy Information Administration, Gasoline and Diesel Fuel Update',
  asOf: '2026-12-14',
  regions: {
    'east-coast': { name: 'East Coast', pricePerGallon: 3.346 },
    midwest: { name: 'Midwest', pricePerGallon: 3.13 },
    'gulf-coast': { name: 'Gulf Coast', pricePerGallon: 2.944 },
    'rocky-mountain': { name: 'Rocky Mountain', pricePerGallon: 3.098 },
    'west-coast': { name: 'West Coast excluding California', pricePerGallon: 3.916 },
    california: { name: 'California', pricePerGallon: 5.051 },
    us: { name: 'U.S. average', pricePerGallon: 3.393 },
  },
} as const;

export type FuelRegion = keyof typeof FUEL_PRICES.regions;

/**
 * Passenger car (Class 1) cash or card toll rate on the Ohio Turnpike in 2026: 10.6 cents per mile.
 * Ohio Turnpike and Infrastructure Commission news release of 2026-12-16,
 * https://www.ohioturnpike.org/ (retrieved 2026-12-19). The same release announces 10.9 cents from
 * 2027-01-01.
 *
 * This is ONE road's rate, not a regional or national average: no sourced average was found.
 */
export const TOLL_RATE = {
  dollarsPerMile: 0.106,
  source: 'Ohio Turnpike 2026 cash/card rate for passenger cars',
  asOf: '2026-12-16',
} as const;
