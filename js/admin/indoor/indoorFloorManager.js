import { localApi } from '../common/adminApi.js';
// =========================
// indoorFloorManager.js
// =========================
export async function getFloors(buildingId){
  return localApi.from('indoor_floors')
    .select('*')
    .eq('building_id', buildingId);
}

