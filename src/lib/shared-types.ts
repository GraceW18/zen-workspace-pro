// Storage contract mirrored in extension/lib/shared-types.js
export interface BlockedSite {
  id: string;
  host: string;
  enabled: boolean;
  strict: boolean;
}
