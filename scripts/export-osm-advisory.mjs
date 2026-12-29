// Public OSM advisory export: no PostgreSQL or external fetch at build time.
import {readOsmStaticRelease} from '../server/osm-advisory-routing.mjs';
import {writeStaticRelease} from '../server/static-map-release.mjs';
if(process.argv.length!==3)throw Error('Usage: npm run export:osm -- <new output folder>');
console.log(JSON.stringify(await writeStaticRelease(process.argv[2],await readOsmStaticRelease()),null,2));
