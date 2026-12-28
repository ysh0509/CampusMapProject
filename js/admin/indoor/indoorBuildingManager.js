// =========================
// indoorBuildingManager.js
// =========================
export async function getBuildings(){
  return localApi.from('indoor_buildings').select('*');
}
