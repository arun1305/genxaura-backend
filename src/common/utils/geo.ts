const EARTH_RADIUS_KM = 6371;

const toRadians = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in kilometres between two lat/lng points. */
export function haversineDistance(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

/**
 * Strip raw coordinates from another user's profile before it leaves the API.
 * Keeps city/country and attaches a rounded distance (km) relative to `viewerCoords` ([lng, lat]).
 */
export function toPublicLocation<T extends { location?: any }>(
  profile: T,
  viewerCoords?: number[] | null,
): Omit<T, 'location'> & { location: { city?: string; country?: string } | null; distance: number | null } {
  const coords = profile.location?.coordinates;
  let distance: number | null = null;
  if (viewerCoords?.length === 2 && coords?.length === 2) {
    const [vLng, vLat] = viewerCoords;
    const [pLng, pLat] = coords;
    // Round up to at least 1 km so exact proximity can't be inferred
    distance = Math.max(1, Math.round(haversineDistance(vLat, vLng, pLat, pLng)));
  }
  const { location, ...rest } = profile as any;
  return {
    ...rest,
    location: location ? { city: location.city, country: location.country } : null,
    distance,
  };
}
