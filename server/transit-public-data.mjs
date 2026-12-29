import {readFile} from 'node:fs/promises';
import {validateTransitNetwork} from '../js/campus/transit-network.js';
// Only the checked-in public source-derived topology is read. No live
// transport API, private DB content, schedule assumptions or credentials.
export async function readTransitData(){const data=JSON.parse(await readFile(new URL('../assets/reference/transit-network.json',import.meta.url),'utf8'));validateTransitNetwork(data);return data;}
