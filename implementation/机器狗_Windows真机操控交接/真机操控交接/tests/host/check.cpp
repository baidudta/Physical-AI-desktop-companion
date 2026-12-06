#include <Arduino.h>
#include <cassert>
#include <iostream>
#include "dog_usb.ino"
SerialFake Serial;unsigned long mockTime;int duty[64];bool attached[64];
void send(std::string s){s+='\n';Serial.output.clear();for(char c:s)Serial.input.push_back(c);while(Serial.available())loop();}
void advance(int ms){for(int i=0;i<ms;i++){++mockTime;loop();}}
void allOff(){for(auto a:attached)assert(!a);}
int main(){setup();allOff();send("HELLO");assert(Serial.output=="DOG_USB_V1\n");send("STATUS");allOff();
 send("WALK");assert(Serial.output=="ERR ARM_REQUIRED\n");send("ARM");advance(5000);send("PLUS FL");assert(Serial.output=="ERR ARM_REQUIRED\n");allOff();
 send("ARM");send("PLUS FL");
#ifdef LAB_FIXTURE
 assert(attached[LEGS[0].pin] && runMode==1);assert(std::count(attached,attached+64,true)==1);advance(300);assert(lastPulse[0]==1520);advance(400);allOff();assert(!armed);
 send("ARM");send("WALK");assert(std::count(attached,attached+64,true)==4);advance(750);for(int i=0;i<4;i++)assert(abs(lastPulse[i]-1500)<=100);advance(850);allOff();
 send("ARM");send("WALK");advance(40);send("STOP");allOff();assert(!runMode && !armed);
 send("ARM");send("MINUS FR");advance(30);send(std::string(60,'A'));allOff();
#else
 assert(Serial.output=="ERR LEG_LOCK\n");allOff();send("ARM");send("WALK");assert(Serial.output=="ERR WALK_LOCK\n");allOff();
#endif
 std::cout<<"PASS\n";}
