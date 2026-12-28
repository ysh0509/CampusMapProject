"""Generate reproducible, synthetic plan photographs only."""
import sys
from pathlib import Path
import cv2
import numpy as np
out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
im=np.full((600,900,3),255,np.uint8)
cv2.rectangle(im,(80,270),(820,330),(0,0,0),4)
for x in (80,300,550,820):
    cv2.line(im,(x,120),(x,270),(0,0,0),4)
    cv2.line(im,(x,330),(x,480),(0,0,0),4)
cv2.line(im,(80,120),(820,120),(0,0,0),4)
cv2.line(im,(80,480),(820,480),(0,0,0),4)
cv2.line(im,(130,300),(770,300),(0,0,220),7)
for x in (180,410,690):
    for y in (270,330):
        cv2.line(im,(x,y),(x+12,y),(255,255,255),7)
cv2.rectangle(im,(90,283),(106,299),(60,140,50),-1)
cv2.rectangle(im,(95,286),(99,296),(255,255,255),-1)
cv2.rectangle(im,(785,343),(805,363),(180,85,35),-1)
cv2.rectangle(im,(792,347),(795,359),(255,255,255),-1)
cv2.rectangle(im,(580,390),(587,406),(180,85,35),-1)
cv2.rectangle(im,(615,390),(622,406),(130,45,160),-1)
for i in range(1,4):
    cv2.imwrite(str(out/f"feature-mig-{i}.png"),im)
    im[0,i-1]=[255-i,255-i,255-i]
