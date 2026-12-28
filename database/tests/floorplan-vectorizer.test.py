"""Synthetic-only regression for local floor-plan proposals (not safety routing)."""
import json
import math
import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
from vision.floorplan_vectorizer import analyse, VERSION, attach_pdf_native_labels, classify_supplemental_walls, semantic_space_geometry


class VectorizerTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.path=Path(self.tmp.name)/"fixture.png"

    def tearDown(self):self.tmp.cleanup()

    def run_plan(self,im,**kwargs):
        cv2.imwrite(str(self.path),im)
        result=analyse(self.path,**kwargs)
        self.assertEqual(result["schemaVersion"],VERSION)
        self.assertIn(result["status"],("REVIEW_REQUIRED","HOLD"))
        json.dumps(result,allow_nan=False)
        p=result["plan"];w,h=p["width"],p["height"]
        nodes={n["id"]:n for n in result["nodes"]}
        self.assertEqual(len(nodes),len(result["nodes"]))
        for n in nodes.values():
            x,y=n["point"];self.assertTrue(0<=x<w and 0<=y<h)
        ids=set()
        for e in result["edges"]+result["gapCandidates"]:
            self.assertNotIn(e["id"],ids);ids.add(e["id"])
            self.assertNotEqual(e["from"],e["to"])
            self.assertEqual(e["points"][0],nodes[e["from"]]["point"])
            self.assertEqual(e["points"][-1],nodes[e["to"]]["point"])
            self.assertAlmostEqual(e["lengthPx"],sum(math.dist(a,b) for a,b in zip(e["points"],e["points"][1:])),places=2)
        for v in p["walls"]:
            for x,y in v["points"]:self.assertTrue(0<=x<w and 0<=y<h)
        self.assertNotIn("<image",result["svg"])
        self.assertNotIn("data:",result["svg"])
        self.assertNotIn("href=",result["svg"])
        for door in p["doors"]:
            self.assertTrue(door["reviewOnly"])
        for region in p["regions"]:
            self.assertTrue(region["reviewOnly"])
            self.assertGreaterEqual(len(region["points"]),3)
        for link in result.get("accessCandidates",[]):
            self.assertTrue(link["reviewOnly"])
        self.assertEqual(result["identityHints"],[])
        return result

    @staticmethod
    def corridor():
        im=np.full((600,900,3),255,np.uint8)
        cv2.rectangle(im,(80,270),(820,330),(0,0,0),4)
        for x in (80,300,550,820):
            cv2.line(im,(x,120),(x,270),(0,0,0),4)
            cv2.line(im,(x,330),(x,480),(0,0,0),4)
        cv2.line(im,(80,120),(820,120),(0,0,0),4)
        cv2.line(im,(80,480),(820,480),(0,0,0),4)
        return im

    def test_red_t(self):
        im=self.corridor()
        cv2.line(im,(130,300),(770,300),(0,0,220),7)
        cv2.line(im,(450,300),(450,200),(0,0,220),7)
        # Make a real open branch in the top wall.
        cv2.line(im,(420,270),(480,270),(255,255,255),7)
        cv2.line(im,(450,300),(450,200),(0,0,220),7)
        d=self.run_plan(im)
        self.assertEqual(d["status"],"REVIEW_REQUIRED")
        self.assertGreaterEqual(len(d["edges"]),3)
        self.assertEqual(d["metrics"]["components"],1)
        self.assertIn("INTERSECTION",{n["kind"] for n in d["nodes"]})
        self.assertFalse(d["quality"]["resubmitRequired"])

    def test_route_crosses_dark_stroke(self):
        im=self.corridor()
        cv2.line(im,(130,300),(770,300),(0,0,220),7)
        cv2.line(im,(450,300),(450,200),(0,0,220),7)
        d=self.run_plan(im)
        self.assertEqual(d["status"],"HOLD")
        self.assertIn("POTENTIAL_WALL_CROSSING",{v["code"] for v in d["quality"]["resubmitReasons"]})

    def test_monochrome_candidate_requires_review(self):
        d=self.run_plan(self.corridor())
        self.assertEqual(d["status"],"REVIEW_REQUIRED")
        self.assertGreaterEqual(len(d["edges"]),1)
        self.assertGreaterEqual(len(d["plan"]["regions"]),6)
        self.assertEqual(d["metrics"]["components"],1)
        self.assertFalse(d["quality"]["resubmitRequired"])

    def test_room_doors_and_exact_access_proposals(self):
        im=self.corridor()
        cv2.line(im,(130,300),(770,300),(0,0,220),7)
        for x in (180,410,690):
            for y in (270,330):cv2.line(im,(x,y),(x+12,y),(255,255,255),7)
        d=self.run_plan(im)
        self.assertEqual(d["status"],"REVIEW_REQUIRED")
        self.assertEqual(len(d["plan"]["regions"]),6)
        self.assertGreaterEqual(len(d["plan"]["doors"]),6)
        self.assertGreaterEqual(len(d["accessCandidates"]),6)
        self.assertGreater(len(d["plan"]["corridorRegions"]),0)
        self.assertTrue(all(v["reviewOnly"] for v in d["accessCandidates"]))
        for r in d["plan"]["regions"]:
            if "displayPoints" in r:
                self.assertLessEqual(r["displayEvidence"]["areaChangeFraction"],.035)
                self.assertTrue(r["displayEvidence"]["drawingOnly"])

    def test_unresolved_room_geometry_holds(self):
        im=self.corridor()
        cv2.line(im,(130,300),(770,300),(0,0,220),7)
        for x in (180,410,690):
            for y in (270,330):cv2.line(im,(x,y),(x+20,y),(255,255,255),7)
        d=self.run_plan(im)
        self.assertEqual(d["status"],"HOLD")
        self.assertIn("ROOM_GEOMETRY_INCOMPLETE",{v["code"] for v in d["quality"]["resubmitReasons"]})

    def test_local_printed_room_label_recovery(self):
        import shutil
        if not shutil.which("tesseract"):self.skipTest("local OCR unavailable")
        im=self.corridor();cv2.line(im,(130,300),(770,300),(0,0,220),7)
        labels=("P201","P202","P204","P205","P206","P207")
        for (x,y),token in zip([(150,200),(365,200),(650,200),(150,420),(365,420),(650,420)],labels):
            cv2.putText(im,token,(x,y),cv2.FONT_HERSHEY_SIMPLEX,.43,(0,0,0),1,cv2.LINE_AA)
        d=self.run_plan(im)
        actual={r.get("label") for r in d["plan"]["regions"]}
        self.assertTrue(set(labels).issubset(actual),actual)

    def test_pdf_text_association_and_conflict(self):
        room={"item":{"points":[[20,20],[80,20],[80,80],[20,80],[20,20]]}}
        tokens=[{"token":"P204","point":[15,15],"evidence":"LOCAL_PDF_NATIVE_TEXT_BOX"}]
        transform=np.diag([2.,2.,1.])
        q=attach_pdf_native_labels([("room",room)],tokens,transform)
        self.assertEqual(q["matched"],1)
        self.assertEqual(room["item"]["label"],"P204")
        self.assertEqual(room["item"]["labelPosition"],[30.0,30.0])
        q=attach_pdf_native_labels([("room",room)],[{"token":"P205","point":[15,15],"evidence":"LOCAL_PDF_NATIVE_TEXT_BOX"}],transform)
        self.assertEqual(q["conflicts"],1)
        self.assertNotIn("label",room["item"])

    def test_facility_pictograms_are_review_only(self):
        im=self.corridor();cv2.line(im,(130,300),(770,300),(0,0,220),7)
        cv2.rectangle(im,(90,283),(106,299),(60,140,50),-1)
        cv2.rectangle(im,(95,286),(99,296),(255,255,255),-1)
        cv2.rectangle(im,(785,343),(805,363),(180,85,35),-1)
        cv2.rectangle(im,(792,347),(795,359),(255,255,255),-1)
        cv2.rectangle(im,(580,390),(587,406),(180,85,35),-1)
        cv2.rectangle(im,(615,390),(622,406),(130,45,160),-1)
        d=self.run_plan(im)
        symbols=d["plan"]["facilities"]
        self.assertEqual(sorted(v["kind"] for v in symbols),["ELEVATOR","EXIT","RESTROOM","RESTROOM"])
        self.assertTrue(all(v["reviewOnly"] for v in symbols))
        self.assertFalse(any(n["kind"] in ("ELEVATOR","EXIT","STAIR") for n in d["nodes"]))

    def test_architectural_display_cleanup_is_non_destructive(self):
        room={"points":[[20,20],[190,20],[190,150],[20,150],[20,20]]}
        original=json.loads(json.dumps(room["points"]))
        semantic_space_geometry(room,(300,400))
        self.assertEqual(room["points"],original)
        walls=[{"points":[[210,30],[370,30]]},{"points":[[212,33],[368,33]]},{"points":[[250,190],[265,190]]}]
        original=json.loads(json.dumps([v["points"] for v in walls]))
        classify_supplemental_walls(walls,[room],(300,400))
        self.assertEqual([v["points"] for v in walls],original)
        self.assertEqual(walls[0]["drawRole"],"SUPPLEMENTAL_STRUCTURE")
        self.assertEqual(walls[1]["drawRole"],"SECONDARY_STRUCTURE")
        self.assertEqual(walls[2]["drawRole"],"SECONDARY_STRUCTURE")
        self.assertTrue(all(v["drawEvidence"]["drawingOnly"] for v in walls))

    def test_blank(self):
        d=self.run_plan(np.full((600,900,3),255,np.uint8))
        self.assertEqual(d["status"],"HOLD")
        self.assertEqual(d["nodes"],[])
        self.assertEqual(d["edges"],[])
        codes={v["code"] for v in d["quality"]["resubmitReasons"]}
        self.assertIn("NO_ROUTE_EVIDENCE",codes)
        self.assertIn("NO_WALL_EVIDENCE",codes)

    def test_small_source_specific_resubmit(self):
        d=self.run_plan(np.full((150,200,3),255,np.uint8))
        self.assertIn("LOW_RESOLUTION",{v["code"] for v in d["quality"]["resubmitReasons"]})

    def test_manual_crop(self):
        d=self.run_plan(self.corridor(),roi=(60,90,780,420))
        self.assertEqual(d["plan"]["width"],780)
        self.assertEqual(d["source"]["transform"],[[1.,0.,-60.],[0.,1.,-90.],[0.,0.,1.]])
        with self.assertRaises(ValueError):analyse(self.path,roi=(-1,0,800,400))

    def test_manual_quad(self):
        # Mild perspective; inverse mapping the four supplied corners.
        quad=(100,70,820,100,800,500,80,530)
        d=self.run_plan(self.corridor(),quad=quad)
        H=np.array(d["source"]["transform"])
        w,h=d["plan"]["width"],d["plan"]["height"]
        for src,dst in zip(np.array(quad).reshape(4,2),[(0,0),(w-1,0),(w-1,h-1),(0,h-1)]):
            q=H@np.array([*src,1]);q=q[:2]/q[2]
            self.assertLess(np.linalg.norm(q-dst),1.2)
        self.assertEqual(d["quality"]["rectification"],"MANUAL_PERSPECTIVE")

    def test_legend_mask(self):
        im=np.full((850,900,3),255,np.uint8)
        im[120:720]=self.corridor()
        cv2.rectangle(im,(30,20),(870,90),(60,140,220),-1)
        cv2.rectangle(im,(120,680),(800,820),(80,155,225),-1)
        cv2.line(im,(150,710),(750,710),(0,0,225),9)
        cv2.line(im,(130,420),(770,420),(0,0,225),7)
        d=self.run_plan(im)
        self.assertEqual(d["source"]["method"],"evacuation-header-crop")
        self.assertTrue(d["source"]["legendMaskDetected"])
        self.assertTrue(d["edges"])
        # No red legend key may survive the mask.
        self.assertTrue(all(n["point"][1]<500 for n in d["nodes"]))

    def test_location_occlusion_separate_hypothesis(self):
        im=self.corridor()
        cv2.line(im,(130,300),(770,300),(0,0,220),7)
        cv2.circle(im,(450,300),25,(25,25,25),-1)
        cv2.rectangle(im,(432,294),(468,306),(25,220,220),-1)
        d=self.run_plan(im)
        self.assertEqual(d["status"],"HOLD")
        self.assertEqual(d["metrics"]["components"],2)
        self.assertEqual(len(d["gapCandidates"]),1)
        self.assertTrue(d["gapCandidates"][0]["reviewOnly"])
        self.assertTrue(d["quality"]["resubmitRequired"])

    def test_red_fill_not_route(self):
        im=np.full((600,900,3),255,np.uint8)
        cv2.rectangle(im,(120,120),(600,300),(0,0,220),-1)
        d=self.run_plan(im)
        self.assertEqual(d["status"],"HOLD")
        self.assertNotEqual(d["metrics"]["routeMethod"],"red-route-marking")


if __name__=="__main__":unittest.main()
