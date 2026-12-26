import { TripDataError } from '@roadtrip/core';
import { AccountError } from '../account/account-links';
import { StorageError } from './trip-storage';

export const UNSAVED_MESSAGE =
  'Changes are not being saved. Free up storage space, and export your trips before closing.';

export function describeProblem(error: unknown): string {
  return error instanceof TripDataError ||
    error instanceof StorageError ||
    error instanceof AccountError
    ? error.message
    : 'Something went wrong. Please try again.';
}
