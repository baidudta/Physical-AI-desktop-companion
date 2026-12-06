#pragma once
#include <algorithm>
#include <cmath>
#include <deque>
#include <sstream>
#include <string>
#define LOW 0
#define OUTPUT 1
#define constrain(x,a,b) (std::max((a),std::min((b),(x))))
extern unsigned long mockTime;
extern int duty[64];extern bool attached[64];
inline unsigned long millis(){return mockTime;}
inline bool ledcAttach(int p,int f,int r){return attached[p]=(f==50 && r==12);}
inline bool ledcDetach(int p){attached[p]=false;return true;}
inline bool ledcWrite(int p,unsigned long d){if(!attached[p])return false;duty[p]=d;return true;}
inline void digitalWrite(int,int){}inline void pinMode(int,int){}
struct SerialFake {std::deque<char> input; std::string output;
void begin(int){} int available(){return input.size();}char read(){char c=input.front();input.pop_front();return c;}
void print(const char* s){output+=s;}void println(const char*s){output+=s;output+='\n';}
};extern SerialFake Serial;
