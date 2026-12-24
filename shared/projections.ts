/** The coordinate systems Australian and global surveys commonly use. */
export function projection(epsg: number): string | null {
  if ([4326, 4283, 7844, 4979, 4939, 7843].includes(epsg)) return "+proj=longlat +datum=WGS84 +no_defs";
  if ([3857, 900913, 3785].includes(epsg)) return "EPSG:3857";
  const utm = (zone: number, south: boolean) => `+proj=utm +zone=${zone}${south ? " +south" : ""} +ellps=GRS80 +units=m +no_defs`;
  if (epsg >= 28346 && epsg <= 28359) return utm(epsg - 28300, true); // MGA94
  if (epsg >= 7846 && epsg <= 7859) return utm(epsg - 7800, true); // MGA2020
  if (epsg >= 32701 && epsg <= 32760) return utm(epsg - 32700, true); // WGS 84, south
  if (epsg >= 32601 && epsg <= 32660) return utm(epsg - 32600, false); // WGS 84, north
  if (epsg === 3577 || epsg === 9473) return "+proj=aea +lat_1=-18 +lat_2=-36 +lat_0=0 +lon_0=132 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs";
  if (epsg === 3308 || epsg === 8058) return "+proj=lcc +lat_1=-30.75 +lat_2=-35.75 +lat_0=-33.25 +lon_0=147 +x_0=9300000 +y_0=4500000 +ellps=GRS80 +units=m +no_defs";
  if (epsg === 3111 || epsg === 7899) return "+proj=lcc +lat_1=-36 +lat_2=-38 +lat_0=-37 +lon_0=145 +x_0=2500000 +y_0=2500000 +ellps=GRS80 +units=m +no_defs";
  return null;
}
