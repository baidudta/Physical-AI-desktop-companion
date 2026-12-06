// USB commissioning firmware, Arduino-ESP32 3.x, direct 50 Hz PWM only.
// Upload is optional and replaces the existing application; see the manual.
#include <Arduino.h>
#include <driver/gpio.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "config.h"

const char *legNames[4] = {"FL", "FR", "RL", "RR"};
static bool on[4] = {}, armed = false, overflow = false;
static int runMode = 0, activeLeg = -1, deltaUs = 0, lastPulse[4] = {};
static unsigned long armedAt = 0, started = 0, lastTick = 0;
static char lineBuf[48]; static unsigned used = 0;

static bool configured(int i) {
  const Cal &c=LEGS[i];
  if(c.pin<0 || c.pin>=GPIO_NUM_MAX || !GPIO_IS_VALID_OUTPUT_GPIO(c.pin)) return false;
  for(int j=0;j<4;j++) if(j!=i && c.pin==LEGS[j].pin) return false;
  return (c.dir==1 || c.dir==-1) && c.lo>=500 && c.hi<=2500 && c.center>=c.lo+20 && c.center<=c.hi-20;
}
static bool walkReady() {
  if(!ALLOW_WALK) return false;
  for(int i=0;i<4;i++) if(!configured(i) || !(LEGS[i].us_per_deg>0 && LEGS[i].us_per_deg<=25)) return false;
  return true;
}
static void off() {
  for(int i=0;i<4;i++) if(on[i]) {
    ledcWrite(LEGS[i].pin,0); ledcDetach(LEGS[i].pin);
    pinMode(LEGS[i].pin,OUTPUT); digitalWrite(LEGS[i].pin,LOW); on[i]=false;
  }
  armed=false;runMode=0;
}
static bool pulse(int i,int us) {
  const Cal &c=LEGS[i];us=constrain(us,c.lo,c.hi);
  if(!ledcWrite(c.pin,(unsigned long)(us*4095L+10000)/20000)) return false;
  lastPulse[i]=us;return true;
}
static bool enableLeg(int i) {
  if(!ledcAttach(LEGS[i].pin,50,12)) return false;
  on[i]=true;return pulse(i,LEGS[i].center);
}
static void fail(const char *reason){off();Serial.println(reason);}
static void process(const char *line) {
  if(!strcmp(line,"STOP")){off();Serial.println("OK STOP PWM_OFF");return;}
  if(!strcmp(line,"HELLO")){Serial.println("DOG_USB_V1");return;}
  if(!strcmp(line,"STATUS")){
    Serial.print(runMode?"BUSY ":(armed?"ARMED ":"IDLE "));
    for(int i=0;i<4;i++){Serial.print(legNames[i]);Serial.print(configured(i)?":OK ":":LOCK ");}
    Serial.println(walkReady()?"WALK:READY":"WALK:LOCK");return;
  }
  if(runMode){fail("ERR BUSY STOPPED");return;}
  if(!strcmp(line,"ARM")){armed=true;armedAt=millis();Serial.println("OK ARM 5s");return;}
  if(!armed || millis()-armedAt>=5000){fail("ERR ARM_REQUIRED");return;}
  armed=false;int i=-1;char verb[8]={},name[4]={},extra[2]={};
  if(!strcmp(line,"WALK")){
    if(!walkReady()){fail("ERR WALK_LOCK");return;}
    for(int j=0;j<4;j++) if(!enableLeg(j)){fail("ERR PWM");return;}
    runMode=2;
  }else{
    if(sscanf(line,"%7s %3s %1s",verb,name,extra)!=2){fail("ERR COMMAND");return;}
    for(int j=0;j<4;j++) if(!strcmp(name,legNames[j])) i=j;
    if(i<0 || (strcmp(verb,"CENTER") && strcmp(verb,"PLUS") && strcmp(verb,"MINUS"))){fail("ERR COMMAND");return;}
    if(!configured(i)){fail("ERR LEG_LOCK");return;}
    activeLeg=i;deltaUs=!strcmp(verb,"PLUS")?20:(!strcmp(verb,"MINUS")?-20:0);
    if(!enableLeg(i)){fail("ERR PWM");return;}
    runMode=1;
  }
  started=millis();lastTick=started;Serial.println("OK RUN");
}
static void tick(){
  unsigned long now=millis();if(armed && now-armedAt>=5000) armed=false;
  if(!runMode)return;
  unsigned long t=now-started,end=runMode==1?700:1600;
  if(t>=end){off();Serial.println("DONE PWM_OFF");return;}
  if(now-lastTick<20)return;
  lastTick=now;
  for(int i=0;i<4;i++) if(on[i]) {
    const Cal &c=LEGS[i];float offset;
    if(runMode==1) offset=deltaUs*c.dir*fminf(1.f,t/200.f)*fminf(1.f,(end-t)/200.f);
    else{
      // From v13.7 results/gait.json, seed 37; slower and smaller than simulation.
      bool front=i<2;float phase=6.2831853f*(2.0400077f*.65f)*(t*.001f)+(front?0:2.7194223f)+(i%2?3.1156899f:0);
      float q=(front?.1754253f:.6f)+(front?.5389602f:.3213695f)*(sinf(phase)+(front?-.3228196f:-.2284947f)*sinf(2*phase+.0816164f));
      offset=c.dir*c.us_per_deg*(q*57.29578f)*.20f*fminf(1.f,t/450.f)*fminf(1.f,(end-t)/350.f);
    }
    // Commissioning envelope: never exceed either the configured range or +/-100 us.
    int target=c.center+lroundf(fminf(100.f,fmaxf(-100.f,offset)));
    target=constrain(target,lastPulse[i]-8,lastPulse[i]+8);
    if(!pulse(i,target)){fail("ERR PWM");return;}
  }
}
void setup(){Serial.begin(115200);Serial.println("DOG_USB_V1 IDLE");}
void loop(){
  tick();
  for(int n=0;n<48 && Serial.available();n++){
    char ch=Serial.read();if(ch=='\r')continue;
    if(ch=='\n'){
      if(overflow)fail("ERR LINE");else if(used){lineBuf[used]=0;process(lineBuf);}
      overflow=false;used=0;
    }else if(ch<32 || ch>126 || used>=sizeof(lineBuf)-1){overflow=true;off();}else if(!overflow) lineBuf[used++]=ch;
  }
}
