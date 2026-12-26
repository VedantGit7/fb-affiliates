/**
 * Draws the outlines for the staff dashboard's country map (SPEC ADM-9) into
 * `src/components/world-map.json`: one SVG path per country, and a dot for those too small to draw
 * at this size. Run once by hand, only to change the map; the app needs none of these packages:
 *
 *   mkdir tmp-map && cd tmp-map && npm init -y
 *   npm i --ignore-scripts world-atlas@2.0.2 topojson-client@3.1.0 d3-geo@3.1.2 i18n-iso-countries
 *   node ../apps/web/scripts/world-map.mjs ../apps/web/src/components/world-map.json
 *
 * Shapes: Natural Earth (public domain) through world-atlas (ISC). Northern Cyprus is drawn with
 * Cyprus and Somaliland with Somalia, as in the ISO 3166 list the platform uses.
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(path.join(process.cwd(), 'package.json'));
const { merge } = require('topojson-client');
const iso = require('i18n-iso-countries');
const { geoEqualEarth, geoPath } = await import(`file://${require.resolve('d3-geo').replace(/\\/g, '/')}`);

const WIDTH = 960;
/** A country with a smaller outline than this gets a dot */
const MIN_AREA = 9;
const BY_NAME = { 'N. Cyprus': 'CY', Somaliland: 'SO', Kosovo: 'XK' };

// Not separate in Natural Earth at these scales (longitude, latitude)
const PLACES = {
  BQ: [-68.3, 12.2],
  CC: [96.8, -12.2],
  CX: [105.6, -10.5],
  GF: [-53.1, 4],
  GI: [-5.35, 36.1],
  GP: [-61.5, 16.2],
  MQ: [-61, 14.6],
  RE: [55.5, -21.1],
  SJ: [16, 78],
  TK: [-171.8, -9.2],
  TV: [179.2, -8.5],
  YT: [45.2, -12.8],
};

const byCode = (file) => {
  const topo = require(`world-atlas/countries-${file}.json`);
  const groups = new Map();
  for (const g of topo.objects.countries.geometries) {
    const code = iso.numericToAlpha2(g.id) ?? BY_NAME[g.properties.name];
    if (!code || code === 'AQ') continue;
    groups.set(code, [...(groups.get(code) ?? []), g]);
  }
  return new Map([...groups].map(([code, gs]) => [code, merge(topo, gs)]));
};

const coarse = byCode('110m');
const fine = byCode('50m');
const all = { type: 'GeometryCollection', geometries: [...coarse.values()] };
const projection = geoEqualEarth().fitWidth(WIDTH, all);
const height = Math.ceil(geoPath(projection).bounds(all)[1][1]);
const draw = geoPath(projection).digits(1);

// Whole dots only, also at the map's edge (islands near the date line)
const place = ([x, y]) => [
  Math.round(Math.min(Math.max(x, 6), WIDTH - 6) * 10) / 10,
  Math.round(y * 10) / 10,
];

const shapes = {};
const dots = {};
for (const [code, shape] of coarse) shapes[code] = draw(shape);
for (const [code, shape] of fine) {
  if (shapes[code] && draw.area(coarse.get(code)) >= MIN_AREA) continue;
  delete shapes[code];
  const [x, y] = draw.centroid(shape);
  if (y >= 0 && y <= height) dots[code] = place([x, y]);
}
for (const [code, at] of Object.entries(PLACES)) dots[code] = place(projection(at));
const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(
  process.argv[2],
  `${JSON.stringify({ width: WIDTH, height, shapes: sorted(shapes), dots: sorted(dots) })}\n`,
);
console.log(`${Object.keys(shapes).length} countries, ${Object.keys(dots).length} dots, ${height} high`);
