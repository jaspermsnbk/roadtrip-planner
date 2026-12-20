import type { Position } from '../model/geo';
import { invalidResponse } from './http';

/** Decodes Valhalla's encoded polyline (6 decimal places, latitude first). */
export function decodePolyline6(encoded: string): Position[] {
  let index = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      // Also catches a truncated string, where charCodeAt is NaN.
      if (!(byte >= 0 && byte < 64)) {
        throw invalidResponse('bad route shape');
      }
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };

  const positions: Position[] = [];
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    lat += next();
    lng += next();
    positions.push([lng / 1e6, lat / 1e6]);
  }
  return positions;
}
