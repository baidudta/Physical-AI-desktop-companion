from pathlib import Path
from PIL import Image,ImageOps,ImageDraw,ImageFilter,ImageFont
import numpy as np
p=Path('海报/黄调展板/奶娃放大版'); tm=Path('C:/Users/lenovo/AppData/Local/Temp'); S=2
files=[next(tm.glob('codex-clipboard-'+k+'-*.png')) for k in ['8be318c2','f8d84dc7','9f8eb71e','59155fe8']]
# Transparent separate assets; artwork only, words remain editable in Canva.
panels=[(166,113,586,334),(47,744,184,881),(485,855,1065,954),(259,1127,644,1234)]
boxes=[(8,5,227,237),(8,0,112,96),(25,12,144,127),(1,5,128,135)]
faces=[(173,123,197),(50,746,127),(490,858,89),(264,1129,96)]
bubbles=[(316,152,582,281),None,(555,891,1060,947),(324,1146,641,1215)]
base=Image.open('海报/黄调展板/实体AI桌宠-黄色展板预览.png').convert('RGBA').resize((1123*S,1587*S)); cv=Image.new('RGBA',base.size); scaled=lambda b:tuple(round(x*S) for x in b)
for i in range(4):
    layer=Image.new('RGBA',cv.size); d=ImageDraw.Draw(layer); bx=bubbles[i]
    if bx:
        x,y,X,Y=bx;d.rounded_rectangle(scaled((x+1,y+3,X+1,Y+3)),radius=19*S,fill='#bc9034');d.rounded_rectangle(scaled(bx),radius=19*S,fill='#fffbef',outline='#504226',width=2*S)
    x,y,diam=faces[i];r=diam/2; d.ellipse(scaled((x-2,y+2,x+diam+2,y+diam+5)),fill='#bf9134');d.ellipse(scaled((x-1,y-1,x+diam+1,y+diam+1)),fill='#423b28');d.ellipse(scaled((x+1,y+1,x+diam-1,y+diam-1)),fill='#fff9dd');
    raw=Image.open(files[i]).convert('RGB').crop(boxes[i]);raw=ImageOps.mirror(raw) if i in (0,1,2) else raw
    a=np.asarray(raw).astype(float);lo=a.min(axis=2); ch=np.ptp(a,axis=2); alpha=np.maximum(np.clip((228-lo)/31,0,1),np.clip((ch-18)/28,0,1));bg=np.array([255,233,153]); a=a*alpha[:,:,None]+bg*(1-alpha[:,:,None]); raw=Image.fromarray(a.astype('uint8'))
    inner=(diam-10)*S;raw=ImageOps.fit(raw,(inner,inner),method=Image.Resampling.LANCZOS);
    if i==0:
        stage=Image.new('RGB',(inner,inner),(255,233,153)); sm=raw.resize((int(inner*.88),int(inner*.88)),Image.Resampling.LANCZOS);stage.paste(sm,((inner-sm.width)//2,(inner-sm.height)//2));raw=stage
    m=Image.new('L',(inner,inner));ImageDraw.Draw(m).ellipse((0,0,inner-1,inner-1),fill=255);layer.paste(raw,scaled((x+5,y+5)),m)
    cv.alpha_composite(layer);layer.crop(scaled(panels[i])).save(p/f'01-{i}.png',optimize=True)
base.alpha_composite(cv)
# rough location proof for heading placement. Text for section 1 will be separately moved in Canva.
d=ImageDraw.Draw(base)
for x,y,s,size,b in [(388,160,'奶娃带看',22,1),(388,198,'瞧，它真会走！',26,1),(388,237,'挥挥手，跟它打个招呼。',21,0),(600,907,'瞧，底盘四角蓝色的就是舵机。',25,0),(382,1151,'掀开顶盖，',23,0),(382,1181,'底盘上连着四条腿。',23,0)]:
    d.text((x*S,y*S),s,fill='#302d21',font=ImageFont.truetype('C:/Windows/Fonts/'+('msyhbd.ttc' if b else 'msyh.ttc'),size*S),anchor='lt')
base.resize((636,900),Image.Resampling.LANCZOS).convert('RGB').save(p/'排布参考.jpg',quality=92)

