// =========================
// indoorNodeManager.js
// =========================
import { localApi } from '../common/adminApi.js';

export async function getNodes(buildingId, floorId){
  return localApi.from('indoor_nodes')
    .select('*')
    .eq('building_id', buildingId)
    .eq('floor_id', floorId);
}

export async function createNode(data){
  return localApi.from('indoor_nodes').insert(data);
}

