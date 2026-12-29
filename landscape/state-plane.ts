// NAD83(2011) state plane coordinates in US survey feet. Longitude and
// latitude derived from these definitions are for display. No epoch or
// vertical datum conversion is implied.
export const statePlane = new Map<number, string>([
  [
    6543,
    "+proj=lcc +lat_1=36.1666666667 +lat_2=34.3333333333 +lat_0=33.75 +lon_0=-79 +x_0=609601.2192024384 +y_0=0 +ellps=GRS80 +units=us-ft +no_defs",
  ],
  [
    6597,
    "+proj=lcc +lat_0=47 +lon_0=-120.833333333333 +lat_1=48.7333333333333 +lat_2=47.5 +x_0=500000.0001016 +y_0=0 +ellps=GRS80 +units=us-ft +no_defs",
  ],
]);
