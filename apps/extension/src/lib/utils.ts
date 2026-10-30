import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

// Consumers pass className overrides that must win over base variant classes
// rather than fighting them on specificity.
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
