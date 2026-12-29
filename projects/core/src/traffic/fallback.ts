import { ProviderError } from '../providers/provider-error';
import type {
  RequestOptions,
  TrafficEstimate,
  TrafficProvider,
  TrafficRequest,
} from '../providers/types';

/** Asks `preferred`, when there is one, and `fallback` when there is not or it fails. */
export class FallbackTrafficProvider implements TrafficProvider {
  constructor(
    /** Read on each call: null while none is set up. */
    private readonly preferred: () => TrafficProvider | null,
    private readonly fallback: TrafficProvider,
  ) {}

  async adjust(request: TrafficRequest, options?: RequestOptions): Promise<TrafficEstimate> {
    const preferred = this.preferred();
    if (!preferred) return this.fallback.adjust(request, options);
    try {
      return await preferred.adjust(request, options);
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'aborted') throw error;
      const code = error instanceof ProviderError ? error.code : 'unavailable';
      return { ...(await this.fallback.adjust(request, options)), fallback: code };
    }
  }
}
