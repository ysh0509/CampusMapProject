import sys,tempfile,unittest
from pathlib import Path
from osgeo import gdal,osr
import numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
from vision.sample_native_dem import sample_native
class NativeDemTests(unittest.TestCase):
    def test_native_spacing_and_nodata(self):
        with tempfile.TemporaryDirectory() as td:
            p=Path(td)/"synthetic_5m.tif";crs=osr.SpatialReference();crs.ImportFromEPSG(5179);crs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER);wgs=osr.SpatialReference();wgs.ImportFromEPSG(4326);wgs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
            tr=osr.CoordinateTransformation(wgs,crs);x,y,*_=tr.TransformPoint(127.,37.55)
            ds=gdal.GetDriverByName("GTiff").Create(str(p),4,4,1,gdal.GDT_Float32);ds.SetProjection(crs.ExportToWkt());ds.SetGeoTransform((x-2.5,5,0,y+2.5,0,-5));band=ds.GetRasterBand(1);band.SetNoDataValue(-9999);band.SetUnitType("m");a=np.arange(16,dtype=np.float32).reshape(4,4)+100;a[0,1]=-9999;band.WriteArray(a);ds=None
            back=osr.CoordinateTransformation(crs,wgs);lon,lat,*_=back.TransformPoint(x+5,y)
            nodes=[{"id":"a","lon":127.,"lat":37.55},{"id":"b","lon":lon,"lat":lat}]
            out=sample_native([p],nodes,"synthetic","test","DTM","synthetic")
            self.assertEqual(out["source"]["tiles"][0]["nativePixelSpacing"],[5.0,5.0]);self.assertEqual(out["nodes"][0]["nativeDemElevationM"],100.0);self.assertIsNone(out["nodes"][1]["nativeDemElevationM"]);self.assertEqual(out["source"]["method"],"NEAREST_NATIVE_RASTER_CELL")
            other=sample_native([p],nodes,"synthetic","test","DSM","synthetic");self.assertEqual(other["nodes"][0]["gradeEligibility"],"NOT_GRADE_ELIGIBLE")
if __name__=="__main__":unittest.main()
