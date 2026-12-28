uniform sampler2D plate, lightMap, texNoise;
uniform float clockTime, ratio, orb, reflection, ripples, mist, stars, lit;
uniform vec2 outputSize;
uniform vec3 firelight,haze,horizon,hit;
varying vec2 sheet;
float sq(float x){return x*x;}
float gauss(float d,float w){return exp(-sq(d/w));}
float n(vec2 q){return texture2D(texNoise,(q+.5)/256.).r;}
float f(vec2 q){return .51*n(q)+.29*n(q*2.07+vec2(17.,2.))+.14*n(q*4.9+vec2(-1.,29.))+.06*n(q*9.14);}
vec3 base(vec2 p){return texture2D(plate,vec2(p.x,1.-p.y),-.82).rgb;}
float pulse(vec2 offset,float age,float speed){
 if(age<0.||age>4.)return 0.;
 float radius=length(offset*vec2(1.,4.4));
 float d=radius-speed*age;
 return sin(106.*d)*gauss(d,.092)*smoothstep(0.,.22,age)*exp(-.88*age);
}
void main(){
 float t=clockTime;
 vec2 pixel=vec2(gl_FragCoord.x,outputSize.y-gl_FragCoord.y)/outputSize;
 vec2 pos=(pixel-.5)*vec2(ratio,1.);
 vec2 av=pos/orb;
 vec2 p=sheet;float x=p.x-.5,y=p.y;
 vec3 col=base(p);
 float fire= .957+.043*sin(t*1.11)+.022*cos(t*2.38);
 float waterline=.57;
 vec2 bounce=av;
 if(y<.395){
  // Pin stars to the distant sphere, not to the floating sparks.
  float sparkle=n(p*84.+vec2(.48*t,.081*t))-.48;
  float sky=1.-smoothstep(.21,.39,y+.22*abs(x));
  float star=max(0.,col.b-.3)*sky;
  col+=vec3(.9,.935,1.)*(sparkle*star*.8*stars);
  float tail=mod(t+17.,34.)-4.;
  if(tail>0.&&tail<1.9){
   vec2 a=pos-vec2(.24-.178*tail,-.386+.071*tail);
   float along=dot(a,vec2(.929,-.37)),across=dot(a,vec2(.37,.929));
   float streak=gauss(across,.0018)*gauss(along,.071)*smoothstep(-.003,.0,along);
   col+=mix(haze,vec3(1.),.66)*sky*stars*.67*(streak+gauss(length(a),.003))*sin(tail*1.653);
  }
 }
 if(y>.232&&y<.666){
  // Thin ribbons in the valleys and a more slowly moving layer just above the lake.
  float high=f(vec2(21.*p.x+.188*t,y*54.+.025*t));
  float low=f(vec2(13.*p.x-.141*t,y*47.-.032*t));
  float detail=f(vec2(51.*p.x+.254*t,101.*y));
  float silk=gauss(y-.425+.224*abs(x)+.027*sin(16.*x+.5)+.017*(high-.49),.016+.037*low);
  float cloud=gauss(y-.513+.241*abs(x)+.016*sin(x*27.+.19*t),.011+.029*high);
  float fog=gauss(y-.563+.007*cos(26.*x+.26*t),.009+.026*low);
  float near=smoothstep(.21,.83,low)*(.27+.73*detail);
  col+=mist*(mix(haze,horizon,.46)*silk*(.20*high-.022)+haze*(.24*cloud*near+.35*fog*near))*gauss(x,.41);
 }
 if(y>=waterline){
  float z=y-waterline;
  float depth=sqrt(z+.015), wet=smoothstep(0.,.023,z);
  vec2 d=vec2(pos.x/(depth+.36),depth*3.4);
  float a=n(d*vec2(12.,73.)+vec2(.37*t,-1.09*t));
  float b=n(d*vec2(26.,117.)+vec2(-.66*t,-1.61*t));
  float c=n(d*vec2(52.,203.)+vec2(.58*t,-2.3*t));
  float h=(a-.5)*.85+(b-.5)*.62+(c-.5)*.34;
  float wave=pulse((pixel-hit.xy)*vec2(ratio,1.),hit.z,.394);
  vec2 point=pos-vec2(0.,.59*orb);
  float wake=pulse(point,mod(t+.78,5.72),.115)*.26*reflection*lit*(.22+.78*b);
  float surface=h*ripples+(wave+wake)*1.53;
  vec2 bend=vec2(.0032*(a-b)*ripples,(.012+.025*depth)*surface);
  vec3 mirror=base(p+bend);
  vec3 reflectedSky=base(vec2(p.x,waterline-z*.88)-bend*1.38);
  col=mix(col,mix(mirror,reflectedSky,.084*min(1.,ripples)),wet);
  col+=wet*(.016*haze*surface+.28*max(0.,wave)*mix(haze,horizon,.51));
  bounce+=wet*vec2((.103+.21*z)*surface,(.029+.054*z)*surface);
  if(lit>.0){
   float disk=length(point*vec2(1.,5.45))/orb;
   float spec=gauss(av.x,.18+.59*z)*gauss(av.y-.91,.50);
   float crest=smoothstep(.21,.61,h+.04)*(.24+.76*c);
   float ring=gauss(disk-.48-.067*sin(t*1.3)-h*.03,.013)*(.37+.89*h);
   col*=1.-spec*vec3(.04,.28,.56)*wet*min(1.,reflection);
   col+=wet*reflection*firelight*fire*(max(0.,wake)*.31+.48*spec*crest+.23*ring)*ripples;
  }
 }
 if(lit>.0){
  vec2 uv=vec2(.5)+bounce*vec2(.25,-1./3.);
  vec4 illumination=texture2D(lightMap,clamp(uv,0.,1.),-.75);
  vec3 radiance=illumination.rgb*illumination.a*fire;
  col+=radiance*(1.-.62*col);
 }
 gl_FragColor=vec4(col,1.);
}
