from pathlib import Path
from PIL import Image as I, ImageDraw as D, ImageOps as O
import numpy as np
from PIL import ImageFont as F
root=Path.cwd(); out=root/'海报/黄调展板/奶娃讲解版'; tmp=Path('C:/Users/lenovo/AppData/Local/Temp'); S=2
files=[next(tmp.glob('codex-clipboard-'+k+'-*.png')) for k in ['f8d84dc7','9f8eb71e','59155fe8']]; cvs=I.new('RGBA',(1123*S,1587*S)); d=D.Draw(cvs)
def coords(t): return tuple(round(v*S) for v in t)
def rounded(box,r,fill,outline=None,b=1):d.rounded_rectangle(coords(box),r*S,fill,outline,width=round(b*S))
def badge(n,x,y,r):
    raw=I.open(files[n]).convert('RGB'); box=[(4,0,110,98),(16,6,137,127),(0,25,115,140)][n]; raw=raw.crop(box)
    ar=np.asarray(raw,dtype=float); lo=ar.min(axis=2); chrom=ar.max(axis=2)-lo; a=np.minimum(np.clip((250-lo)/18,0,1),1); a=np.maximum(a,np.clip(chrom/22,0,1)); back=np.array([255,243,196.]); ar=ar*a[:,:,None]+back*(1-a[:,:,None]); raw=I.fromarray(ar.astype('uint8')); raw=O.fit(raw,(2*r*S,2*r*S),method=I.Resampling.LANCZOS); raw=O.mirror(raw) if n!=2 else raw
    mask=I.new('L',raw.size); D.Draw(mask).ellipse((0,0,raw.width-1,raw.height-1),fill=255)
    rect=(x,y,x+2*r,y+2*r); d.ellipse(coords((x-1,y+2,x+2*r+1,y+2*r+4)), fill='#c6932e'); cvs.paste(raw,(x*S,y*S),mask); d.ellipse(coords(rect),outline='#42391f',width=2*S)
def card(box,r=16):
    x,y,X,Y=box; rounded((x+1,y+3,X+1,Y+3),r,'#ce9d3c'); rounded(box,r,'#fffbee','#534522',1.5)
# The avatar intercepts the left border of each panel, like a speaker tag.
card((246,172,563,306),20); badge(0,167,191,48)
card((359,896,872,945),20); badge(1,324,892,28)
card((326,1151,643,1214),16); badge(2,278,1155,29)
cvs.save(out/'奶娃对话框-透明叠层.png',optimize=True)
# Local proof, preserving editing text as a separate layer in Canva.
proof=I.open(root/'海报/黄调展板/实体AI桌宠-黄色展板预览.png').convert('RGBA').resize(cvs.size,I.Resampling.LANCZOS);proof.alpha_composite(cvs); draw=D.Draw(proof)
for x,y,txt,size,bold in [(279,180,'奶娃带看',20,True),(279,213,'挥挥手，看它迈步！',23,False),(279,246,'小屏上还能看任务进度。',23,False),(394,907,'看中间，底盘四角蓝色的就是舵机。',22,False),(355,1156,'从顶盖往下看，',20,False),(355,1181,'四条腿就装在底盘上。',20,False)]:
    font=F.truetype('C:/Windows/Fonts/'+('msyhbd.ttc' if bold else 'msyh.ttc'),size*S); draw.text((x*S,y*S),txt,fill='#302d21',font=font,anchor='lt')
proof.resize((750,1060),I.Resampling.LANCZOS).convert('RGB').save(out/'布局校样.jpg',quality=95)
