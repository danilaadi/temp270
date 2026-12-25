// PSS-270 Web — motorul YM2413 (OPLL) portat din C# (Opll.cs / Engine.cs), rulat ca AudioWorklet.
// Melodie (9 voci), cu al doilea strat, Stereo Symphonic si filtrul lo-fi al orgii.
'use strict';

const ChipRate = 49716.0;

// ---- tabele cip ----
const Mul = [1,2,4,6,8,10,12,14,16,18,20,20,24,24,30,30];
const StepTab = [[0,1,0,1,0,1,0,1],[0,1,0,1,1,1,0,1],[0,1,1,1,0,1,1,1],[0,1,1,1,1,1,1,1]];
const Pm = [[0,0,0,0,0,0,0,0],[0,0,1,0,0,0,-1,0],[0,1,2,1,0,-1,-2,-1],[0,1,3,1,0,-1,-3,-1],
            [0,2,4,2,0,-2,-4,-2],[0,2,5,2,0,-2,-5,-2],[0,3,6,3,0,-3,-6,-3],[0,3,7,3,0,-3,-7,-3]];
const Ksl = [0,18,24,27.75,30,32.25,33.75,35.25,36,37.5,38.25,39,39.75,40.5,41.25,42];
const Exp = new Int32Array(256);
const Wave = [new Int32Array(1024), new Int32Array(1024)];
(function(){
  for (let i=0;i<256;i++) Exp[i] = Math.round((Math.pow(2, i/256.0) - 1) * 1024);
  const q = new Int32Array(256);
  for (let i=0;i<256;i++) q[i] = Math.round(-Math.log2(Math.sin((i+0.5)*Math.PI/512)) * 256);
  for (let i=0;i<512;i++){
    const v = i<256 ? q[i] : q[511-i];
    Wave[0][i] = v;        Wave[0][i+512] = (0x8000 | v);
    Wave[1][i] = v;        Wave[1][i+512] = 0x0fff;
  }
})();

// ---- Patch (sunet) ----
const ChipStep = 51, ChipOff = 7;
const Slopes = [0,15,30,60];
// miscarea procesorului orgii pe nota tinuta
const MotSteps = [0,3535,3535,5303,1768,3535,3535,1768,1768,1060];
const MotJumps = [[0],[0],[12,0],[0,12,-12],null,[12,0],[0,12],[0]];
const Siren = [3,2,1,0,1,1,2,3,4], Up = [0,16,32,64,128], Down = [0,-9,-17,-33,-65];
const BarkS = [-17,-9,-5,-3,-2,0], WhistleS = [-16,0];
// nume motion
const M_Repeat=1, M_Octaves=2, M_Three=3, M_SirenM=4, M_Tremolo=5, M_Drop=6, M_Bell=7, M_Bark=8, M_Whistle=9;

class Patch {
  constructor(){
    this.Name=""; this.R=new Uint8Array(8); this.Octave=0; this.Volume=15;
    this.Layer=-1; this.LayerCents=0; this.LayerShift=0;
    this.LevelFine=0; this.SlopeFine=[0,0]; this.Off=ChipOff; this.Motion=0;
  }
  get(reg,shift,mask){ return (this.R[reg]>>shift)&mask; }
  slope(op){ return Slopes[this.get(2+op,6,3)] + this.SlopeFine[op]; }
  motionStep(){ return MotSteps[this.Motion]; }
  strikes(step){ const m=this.Motion; return m===M_Repeat||m===M_Bell||m===M_Tremolo||((m===M_Drop||m===M_Whistle)&&step===1); }
  fade(step){ return this.Motion===M_SirenM ? Math.floor((step+8)/18) : 0; }
  jump(step, note, second){
    const m=this.Motion;
    if (m===M_Drop) step = Math.min(step,1);
    if (m<M_SirenM || (MotJumps.length>m && MotJumps[m]!==null)){
      const a=MotJumps[m]; return a[((step%a.length)+a.length)%a.length];
    }
    const slide = m===M_Bark?BarkS : m===M_Whistle?WhistleS : null;
    const off = slide!==null ? slide[Math.min(step, slide.length-1)]
              : (second?Down:Up)[Siren[step%Siren.length]];
    const key = note - 12*Math.floor(note/12);
    return 12*Math.log2(1 + off/(172.43*Math.pow(2,key/12)));
  }
}

// ---- Slot (operator + anvelopa) ----
const S_Damp=0, S_Attack=1, S_Decay=2, S_Sustain=3, S_Release=4;
function slopeKsl(ksl,t){ return ksl===0?0 : ((( (t>>(3-ksl)) )/0.375)|0)<<4; }

class Slot {
  constructor(){
    this.Phase=0; this.PgOut=0; this.Eg=127; this.State=S_Release; this.Out0=0; this.Out1=0;
    this.mul=0; this.sl=0; this.tll=0; this.rks=0; this.wave=0;
    this.ar=0; this.dr=0; this.rr=0; this.off=ChipOff;
    this.am=false; this.vib=false; this.egt=false;
    this.Raw=false; this.Fast=0; this.fnum=0; this.blk=0;
  }
  load(flags, ksl, tlUnits, ardr, slrr, waveform, fnumIn, blkIn, forceVib, levelFine, slopeFine, offRate){
    levelFine=levelFine||0; slopeFine=slopeFine||0; offRate=(offRate===undefined?ChipOff:offRate);
    this.off=offRate; this.fnum=fnumIn; this.blk=blkIn;
    this.am=(flags&0x80)!==0; this.vib=forceVib||((flags&0x40)!==0); this.egt=(flags&0x20)!==0;
    const ksr=(flags&0x10)!==0; this.mul=Mul[flags&15];
    this.ar=ardr>>4; this.dr=ardr&15; this.sl=slrr>>4; this.rr=slrr&15; this.wave=waveform;
    let org=fnumIn, orgBlk=blkIn;
    if (!this.Raw && org>=335 && orgBlk<7){ org>>=1; orgBlk++; }
    const bf=(orgBlk<<1)|(org>>8);
    this.rks = ksr ? bf : bf>>2;
    this.tll=(tlUnits<<4)+8*levelFine;
    if (ksl>0 || slopeFine>0){
      const t=(Ksl[fnumIn>>5] - 6.0*(7-blkIn))|0;
      if (t>0){
        let a=slopeKsl(ksl,t);
        if (slopeFine>0) a += ((slopeKsl(ksl+1,t)-a)*slopeFine/(ksl===2?30:15))|0;
        this.tll+=a;
      }
    }
  }
  start(){ this.Phase=0; this.begin(); }
  begin(){
    if (this.ar>0 && Math.min(15, this.ar+(this.rks>>2))===15){ this.Eg=0; this.State=S_Decay; }
    else { this.Eg=127; this.State=S_Attack; }
  }
  tick(counter, pmStep, sus){
    const pm = this.vib ? Pm[this.fnum>>6][pmStep] : 0;
    this.Phase = (this.Phase + ((((this.fnum*2+pm)*this.mul)<<this.blk)>>2)) & 0x7ffff;
    this.PgOut = this.Phase>>9;
    let r;
    switch(this.State){
      case S_Attack: r=this.ar; break;
      case S_Decay: r=this.dr; break;
      case S_Sustain: r=this.egt?0:this.rr; break;
      case S_Release: r=sus?5:(this.egt?this.rr:this.off); break;
      default: r=12; break;
    }
    if (r>0){
      const eff=Math.min(63, r*4 + ((this.State===S_Attack||this.State===S_Damp)?this.rks:this.rks+this.Fast));
      const rh=eff>>2; const tab=StepTab[eff&3];
      if (this.State===S_Attack){
        let shift=0;
        if (rh<12){
          const s=13-rh; const mask=(((1<<s)-1)&~3)>>>0;
          if (((counter&mask)>>>0)===0 && tab[(counter>>s)&7]!==0) shift=4;
        } else if (rh<15){
          shift=(16-rh)-tab[(counter&12)>>1];
        } else this.Eg=0;
        if (shift>0) this.Eg=Math.max(0, this.Eg-(this.Eg>>shift)-1);
      } else {
        let d;
        if (rh<13){ const s=13-rh; d=((counter&((1<<s)-1))>>>0)===0 ? tab[(counter>>s)&7] : 0; }
        else if (rh===13) d=tab[counter&7];
        else if (rh===14) d=1+tab[counter&7];
        else d=2;
        this.Eg=Math.min(127, this.Eg+d);
      }
    }
    if (this.State===S_Attack && this.Eg===0) this.State=S_Decay;
    else if (this.State===S_Decay && this.sl!==15 && (this.Eg>>3)>=this.sl) this.State=S_Sustain;
  }
  output(phase, amLevel){
    this.Out1=this.Out0;
    if (this.Eg>=124){ this.Out0=0; return 0; }
    const att=Math.min(127<<4, ((this.Eg+(this.am?amLevel:0))<<4)+this.tll);
    const i=Wave[this.wave][phase&1023]+att;
    const t=Exp[(i&255)^255]+1024;
    const res=t>>((i&0x7f00)>>8);
    this.Out0=(((i&0x8000)!==0?~res:res)<<1);
    return this.Out0;
  }
}

// ---- Voice (2 operatori) ----
function toFnum(note){
  const f=440.0*Math.pow(2,(note-69)/12);
  let blk;
  for (blk=0;blk<7;blk++) if (f*(1<<(19-blk))/ChipRate < 511.5) break;
  const fnum=Math.max(1, Math.min(511, Math.round(f*(1<<(19-blk))/ChipRate)));
  return [fnum,blk];
}

class Voice {
  constructor(){
    this.Mod=new Slot(); this.Car=new Slot();
    this.Mod.Eg=0; this.Mod.State=S_Decay;
    this.Patch=null; this.Note=-1; this.Key=false; this.Held=false; this.Stamp=0;
    this.Pitch=0; this.Target=0; this.Glide=0; this.Shift=0;
    this.VelAtt=0; this.BaseAtt=0; this.Part=-1; this.Second=false;
    this.feedback=0; this.fnum=0; this.blk=0; this.lastTuned=NaN;
    this.clock=0; this.step=0; this.together=true;
  }
  get Silent(){ return !this.Key && !this.Held && this.Car.State===S_Release && this.Car.Eg>=124; }
  refresh(pitchOffset, vibrato){
    if (!this.Patch) return;
    const p=this.Patch;
    const tuned=this.Pitch+pitchOffset+12*p.Octave+p.jump(this.step,this.Pitch-this.Shift,this.Second);
    if (tuned!==this.lastTuned){ const fb=toFnum(tuned); this.fnum=fb[0]; this.blk=fb[1]; this.lastTuned=tuned; }
    const r=p.R;
    this.Mod.load(r[0], r[2]>>6, (r[2]&63)<<1, r[4], r[6], (r[3]>>3)&1, this.fnum, this.blk, vibrato, p.LevelFine, p.SlopeFine[0]);
    this.Car.load(r[1], r[3]>>6, (Math.min(15, 15-p.Volume+p.fade(this.step))<<3)+this.VelAtt, r[5], r[7], (r[3]>>4)&1, this.fnum, this.blk, vibrato, 0, p.SlopeFine[1], p.Off);
    this.feedback=r[3]&7;
  }
  keyOn(knock){
    this.together=!knock;
    this.Mod.State=this.Car.State=S_Damp;
    this.arm();
  }
  restart(){ this.clock=0; this.step=0; }
  advance(knock){
    if (this.Patch.Motion===0 || (this.clock+=32)<this.Patch.motionStep()) return;
    this.clock-=this.Patch.motionStep(); this.step++;
    if (this.Patch.strikes(this.step) && (this.Key||this.Held)) this.keyOn(knock);
  }
  rest(counter, pmStep){ this.Mod.tick(counter, pmStep, false); }
  arm(){
    if (this.Car.State===S_Damp && this.Car.Eg>=124){ this.Car.start(); this.Mod.Phase=0; if (this.together) this.Mod.begin(); }
    if (!this.together && this.Mod.State===S_Damp && this.Mod.Eg>=124) this.Mod.begin();
  }
  keyOff(){ this.Car.State=S_Release; }
  tick(counter, pmStep, amLevel, sus){
    this.Mod.tick(counter, pmStep, sus);
    this.Car.tick(counter, pmStep, sus);
    this.arm();
    const fb = this.feedback>0 ? (this.Mod.Out0+this.Mod.Out1)>>(9-this.feedback) : 0;
    const m = this.Mod.output(this.Mod.PgOut+fb, amLevel);
    return this.Car.output(this.Car.PgOut + 2*(m>>1), amLevel);
  }
}

// ---- Tobe (modul rhythm al cipului) ----
class Drums {
  constructor(){
    const chip=()=>{ const s=new Slot(); s.Raw=true; return s; };
    this.bdM=chip(); this.bdC=chip(); this.hh=chip(); this.sd=chip(); this.tom=chip(); this.cym=chip();
    this.noise=1;
    this.bdM.load(0x01,0,0x18<<1,0xdf,0x6a,0,0x120,2,false);
    this.bdC.load(0x01,0,0,0xf8,0x6d,0,0x120,2,false);
    this.hh.load(0x01,0,24,0xc8,0xa7,0,0x150,2,false);
    this.sd.load(0x01,0,11,0xd8,0x68,0,0x150,2,false);
    this.tom.load(0x05,0,13,0xf8,0x59,0,0x1c0,0,false);
    this.cym.load(0x01,0,4,0xaa,0x55,0,0x1c0,0,false);
    for (const s of [this.bdM,this.bdC,this.hh,this.sd,this.tom,this.cym]) s.Fast=1;
  }
  hit(d){ switch(d){ case 0:this.bdM.start();this.bdC.start();break; case 1:this.sd.start();break;
    case 2:this.tom.start();break; case 3:this.cym.start();break; case 4:this.hh.start();break; } }
  tick(c){
    if ((this.noise&1)!==0) this.noise=(this.noise^0x800200)>>>0;
    this.noise=this.noise>>>1; const n=(this.noise&1)!==0;
    this.bdM.tick(c,0,false); this.bdC.tick(c,0,false);
    this.hh.tick(c,0,false); this.sd.tick(c,0,false); this.tom.tick(c,0,false); this.cym.tick(c,0,false);
    const h=this.hh.PgOut, y=this.cym.PgOut; const bit=(v,b)=>(v>>b)&1;
    const ring=((bit(h,2)^bit(h,7))|(bit(h,3)^bit(y,5))|(bit(y,3)^bit(y,5)))!==0;
    const m=this.bdM.output(this.bdM.PgOut+((this.bdM.Out0+this.bdM.Out1)>>2),0);
    let o=this.bdC.output(this.bdC.PgOut+2*(m>>1),0);
    o+=this.sd.output(bit(this.sd.PgOut,8)!==0?(n?0x300:0x200):(n?0:0x100),0);
    o+=this.tom.output(this.tom.PgOut,0);
    o+=this.cym.output(ring?0x300:0x100,0);
    o+=this.hh.output(ring?(n?0x2d0:0x234):(n?0x34:0xd0),0);
    return o;
  }
}

// ---- Ritmuri (din Rhythm.cs) ----
const RHYTHM = [
 {n:"8 Beat",spb:4,rows:["x.....x.x.....x.","....x.......x...","................","................","x.x.x.x.x.x.x.x."],
   fill:["x.x...x.......x.","....x.....x..x..","..............x.","......x.........","x.x.x..........."]},
 {n:"16 Beat",spb:4,rows:["x......xx.x....xx......xx......x","....x.......x.......x.......x...","................................","................................","xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
   fill:["x..xx.........xx",".......xxxxx....","............xx..",".x...x..........","x..............."]},
 {n:"Country",spb:4,rows:["x...x...x...x...","..x...x...x...x.","................","................","x.x.x.x.x.x.x.x."],
   fill:["x...x...x...x...","..x...x...xxxxxx","................","....x...........","x.x.....x......."]},
 {n:"Samba",spb:4,rows:["x...x...x...x...","x.x....x.x......","....x......xx...","................","xxxxxxxxxxxxxxxx"],
   fill:["x.....x.x.......","x.............xx",".x.xx...........","............x...","xxx.....xx.x...."]},
 {n:"Bossa nova",spb:4,rows:["x.....x.x.....x.x.....x.x.....x.","....x.....x.....x...x.....x.....","................................","................................","x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x."],
   fill:["x...........x...","........x.......","..x.x...........","............x...","x.....x........."]},
 {n:"Disco",spb:4,rows:["x...x...x...x...","....x.......x...","................","................","x.xxx.xxx.xxx.xx"],
   fill:["x...x...x.......","....x.....x.x.xx","................","................","x.xxx.xx........"]},
 {n:"12 Beat",spb:3,rows:["x....xx....x","...x.....x..","............","............","xxxxxxxxxxxx"],
   fill:["x....x.....x","...x..xxx...",".........xx.","..x.........","xx.xxx......"]},
 {n:"Waltz",spb:4,rows:["x...........","....x...x...","............","x...........","............"],
   fill:["x...x...x...","..x.x...x...","............","x.......x...","............"]},
 {n:"March",spb:4,rows:["x...x...x...x...x...x...x...x...","..x...x...x...x...x...x...xx..x.","................................","................................","x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x."],
   fill:["x...x...x.x.x.x.","..xxx.xxx.xxxxxx","................","....x...x...x...","x..............."]},
 {n:"Swing",spb:3,rows:["x.....x.....","...x.....x..","............","x..x.xx..x.x","............"],
   fill:["x....x...x..","..xx....x..x","............","x....x...x.x","............"]},
];
RHYTHM.forEach(r=>r.bar=r.fill[0].length);

// ---- Acompaniament (din Accomp.cs), jumatati de pas ----
const _Long="x------. x------. x------. x------.";
const _C1="....x--- --...... x------- --......", _C2="....x--- --..x-.. ....x--- ---.x-..";
const _W="........ x-...... x--.....", _M="....x-.. ....x-.. ....x-.. ....x-..";
const _Bo="x...x... ....x... ....x--- -------.", _Bo2="x-...... x------. ....x--- ---.x...";
const _Sw="x----------- ....x.x----.", _Sw1="x........... ....x.......", _Sw3="x........... ....x.x----.";
// tonuri ROM: Flute3 Clarinet4 Trumpet6 Violin1 Synth9 Acoustic13 Guitar14 Piano0
const ACCOMP_RAW = [
 {b:13,ba:24,c:3,ca:24, r:[ // 8 Beat
   ["R------- ----R--- R------- ----F---","R------- ----R--- R---R--- ----F---","R------- ----R--- R------- ----F---","R------- ----R--- R------- ----F---"],
   [_Long,"x------. x------. x------. ....x--."],[_Long],[_Long,"x------. x------. x------. x--.x--."]]},
 {b:14,ba:38,c:6,ca:32, r:[ // 16 Beat
   ["R------. ......F- R---R--- ......R-","R------. ......F- R---.... ..T-..G-","R------. ......F- R------- ......F-","R------. ......R- R---.... ..R-..F-"],
   ["x---.... x....... ....x--. ..x-..x.","x---.... ..x...x. ..x----. x.......","x---.... x....... ....x--. ..x-..x.","x---.... ..x...x. ..x----. x.....x."],
   ["x---..x. x....... ....x--. ..x-..x.","x---..x. ..x...x. ..x----. x.......","x---..x. x....... ....x--. ..x-..x.","x---..x. ..x...x. ..x----. x.....x."],
   ["x---..x. x....... ....x--. ..x-..x.","x---..x. ..x...x. ..x----. x.......","x---..x. x....... ....x--. ..x-..x.","x---..x. ..x...x. ..x----. x.....x."]]},
 {b:13,ba:24,c:1,ca:16, r:[ // Country
   ["R-----.. F-----.. R-----.. F-----..","R-----.. F-----.. R-----.. F---R---","R-----.. F-----.. R-----.. F-----..","R-----.. F-----.. R-----.. F-----.."],
   [_C1,"....X--- --...... x---.... ....X-.."],["....x--- --..x-.. ........ ....x-..",_C2],["....x--- --..x-.. ....x--- --..x-..",_C2]]},
 {b:13,ba:24,c:4,ca:32, r:[ // Samba
   ["R-...... F------- R-....R- F-------","R-...... F------- R-...... ..F---F-"],
   ["....x... ....x... ....X... ..x...x.","X...x... x.....x. ....x... x......."],
   ["....x... x.x.x... x...x... ..x...x.","x...x... x.x...x. ....x... x...x..."],
   ["....x... x.x.x... x...x... ..x.....","x...x... x.x..... ....x... x...x..."]]},
 {b:13,ba:24,c:3,ca:24, r:[ // Bossa nova
   ["R------- ----R--- R------- --------","R------- ----R--- R---F--- ----F---","R------- ----R--- R------- ----F---","R------- ----R--- R---F--- ----F---"],
   ["........ x------. ....x--- ---.x...",_Bo],[_Bo2,_Bo],[_Bo2,_Bo]]},
 {b:14,ba:38,c:9,ca:32, r:[ // Disco
   ["R---R-.. R-..R--- ----R-.. R-..A-F-","R-..R-.. R-..R-.. R-..R-.. R-..D-T-"],
   ["X----.X. ....X... ....X... ..X----.","X----... ....x... ....X... X-......","X----.X. ....X... ....X... ..X----.","X----... ....x... ....X... X-..x.x."],
   ["x----.x. ....x... ....x... ..x----.","x----.x. ....x... ....x... x-......","x----.x. ....x... ....x... ..x----.","x----.x. ....x... ....x... x-..x.x."],
   ["x----.x. ....x... ....x... ..x----.","x----.x. ........ ....x... x-......","x----.x. ....x... ....x... ..x----.","x----.x. ........ ....x... x-..x.x."]]},
 {b:0,ba:32,c:6,ca:32, r:[ // 12 Beat
   ["R---------R- G---------R-","R---------R- F----------.","R---------R- F---------R-","R---------R- F----------."],
   ["......x..... ......x....."],["......x..... ......x....."],["......x..... ......x....."]]},
 {b:0,ba:32,c:1,ca:16, r:[ // Waltz
   ["R------- -------- ------..","F------- -------- ------.."],[_W],[_W],[_W]]},
 {b:0,ba:32,c:6,ca:32, r:[ // March
   ["R---.... F---.... R---.... F---....","R---.... F---.... R---.... F---R-..","R---.... F---.... R---.... F---....","R---.... F---.... R---.... F---...."],[_M],[_M],[_M]]},
 {b:13,ba:24,c:6,ca:32, r:[ // Swing
   ["R---------R- F---------R-","R----------- F-----R-----"],[_Sw,_Sw1,_Sw,_Sw3],[_Sw,_Sw1,_Sw,_Sw3],[_Sw,_Sw1,_Sw,_Sw3]]},
];
const ACCOMP = ACCOMP_RAW.map(p=>{
  const tracks=[]; for (let t=0;t<4;t++){ const src=p.r[t].map(s=>s.replace(/ /g,'')); const bars=[]; for (let i=0;i<4;i++) bars.push(src[i%src.length]); tracks.push(bars); }
  return {bass:p.b, bassAtt:p.ba, chord:p.c, chordAtt:p.ca, tracks};
});

// ---- Chord (detectie acord din clapele din stanga) ----
const ChordLastKey=59;
const ChordShapes=["4,7|","3,7| m","4,7,10|7","3,7,10| m7","4,7,11| maj7","3,6| dim","3,6,9| dim7","4,8| +","5,7| sus4","3,6,10| m7b5","4,10|7","3,10| m7","4,7,9| 6","3,7,9| m6"];
class Chord {
  constructor(){ this.Root=-1; this.Third=4; this.Fifth=7; this.Top=-1; this.Suffix=""; }
  static make(root, shape){
    const f=shape.split('|'), i=f[0].split(',');
    const c=new Chord(); c.Root=root; c.Suffix=f[1]; c.Third=parseInt(i[0]);
    const second=parseInt(i[1]); if (second>8) c.Top=second; else c.Fifth=second;
    if (i.length>2) c.Top=parseInt(i[2]); return c;
  }
  static find(held, multi){
    let mask=0, count=0, lowest=-1, highest=-1;
    for (let n=0;n<held.length;n++) if (held[n]){ if (lowest<0) lowest=n; highest=n; if (((mask>>(n%12))&1)===0) count++; mask|=1<<(n%12); }
    if (count===0) return null;
    if (multi){
      for (let r=0;r<12;r++){ const root=(lowest+r)%12; if (((mask>>root)&1)===0) continue;
        for (const s of ChordShapes){ let m=1<<root;
          for (const iv of s.substring(0,s.indexOf('|')).split(',')) m|=1<<((root+parseInt(iv))%12);
          if (m===mask) return Chord.make(root,s); } }
      return null;
    }
    if (count===1) return Chord.make(highest%12,"4,7|");
    let black=false, white=false;
    for (let n=lowest;n<highest;n++) if (held[n]){ const k=n%12; if (k===1||k===3||k===6||k===8||k===10) black=true; else white=true; }
    return Chord.make(highest%12, black?(white?"3,7,10| m7":"3,7| m"):"4,7,10|7");
  }
  voicing(transpose){
    const v=[this.Root, this.Root+this.Third, this.Root+(this.Top>=0?this.Top:this.Fifth)];
    for (let k=0;k<3;k++) v[k]=56+(((v[k]+transpose-56)%12)+12)%12;
    v.sort((a,b)=>a-b); return v;
  }
  bass(step, transpose){
    const root=36+(((this.Root+transpose)%12)+12)%12;
    switch(step){ case 'F': return root+this.Fifth-12; case 'G': return root+this.Fifth;
      case 'T': return root+this.Third; case 'D': return root+2; case 'A': return root-3; default: return root; }
  }
}

// ---- Engine (melodie + ritm + acompaniament) ----
const Taps=24, Phases=512;

class Engine {
  constructor(sampleRate){
    this.voices=[]; for (let i=0;i<9;i++) this.voices.push(new Voice());
    this.counter=0; this.pmPhase=0; this.amPhase=0; this.lastPitch=-1;
    this.Current=null; this.Bank=null; this.Rom=null;
    this.Sustain=false; this.Vibrato=false; this.Velocity=false; this.LoFi=true;
    this.Symphonic=true; this.SymDepth=0.5; this.SymHz=2.045; this.SymMix=0.7;
    this.Volume=0.7; this.Knock=true; this.Transpose=0; this.TuneCents=0; this.Bend=0; this.ModWheel=0;
    this.pedal=false;
    this.stack=new Int32Array(128); this.stackVel=new Int32Array(128); this.stackCount=0;
    this.down=new Uint8Array(128);
    // resampling
    this.outRate=sampleRate; this.kernel=null;
    this.hm=new Float32Array(Taps*2); this.hpos=0; this.frac=0;
    this.mel1=0; this.mel2=0; this.lowA=0; this.lowB=0;
    // symphonic (delay modulat)
    this.symBuf=new Float32Array(1<<12); this.symMask=(1<<12)-1; this.symPos=0; this.symPhase=0;
    this.setRate(sampleRate);
    // tone collect
    this.tone=new Array(8); this.toneShift=new Float64Array(8); this.tonePart=new Int32Array(8); this.toneSecond=new Uint8Array(8); this.tones=0;
    this.stamp=0;
    // ---- ritm + acompaniament ----
    this.drums=new Drums();
    this.band=[]; for (let i=0;i<4;i++) this.band.push(new Voice());
    this.lastStep=['.','.','.','.']; this.left=new Uint8Array(128);
    this.accomp=false; this.chordChanged=false; this.secondHalf=false; this.fingers=0;
    this.bandClock=0; this.pressedAt=0; this.chord=null;
    this.Playing=false; this.SynchroArmed=false; this.Fill=false; this.filling=false;
    this.Pattern=0; this.Tempo=120; this.StepIndex=-1; this.stepLeft=0;
    this.DrumVolume=0.7; this.AccompVolume=0.7;
    this.hd=new Float32Array(Taps*2); this.low1=0; this.low2=0;
  }
  get splitKey(){ return ChordLastKey+1; }
  get bandActive(){ return this.accomp && this.fingers!==2; }
  setRate(rate){
    const cut=Math.min(1.0, rate/ChipRate)*0.92;
    const k=new Float32Array((Phases+1)*Taps);
    for (let p=0;p<=Phases;p++){
      let sum=0;
      for (let t=0;t<Taps;t++){
        const x=t-(Taps/2-1)-p/Phases;
        let w=0.5+0.5*Math.cos(Math.PI*x/(Taps/2));
        if (Math.abs(x)>=Taps/2) w=0;
        const s=Math.abs(x)<1e-9?cut:Math.sin(Math.PI*cut*x)/(Math.PI*x);
        k[p*Taps+t]=s*w; sum+=s*w;
      }
      for (let t=0;t<Taps;t++) k[p*Taps+t]/=sum;
    }
    this.kernel=k; this.outRate=rate;
    this.lowA=1-Math.exp(-2*Math.PI*2500/rate);
    this.lowB=1-Math.exp(-2*Math.PI*11000/rate);
  }
  get pitchOffset(){ return this.Bend + this.TuneCents/100.0; }

  layerOf(p){
    const chip=p.Layer-200;
    if (chip>=0 && chip<15 && this.Rom) return this.Rom[chip];
    return this.Bank && p.Layer>=0 && p.Layer<this.Bank.length ? this.Bank[p.Layer] : null;
  }
  shiftOf(p, note){
    if (p.LayerCents!==ChipStep) return p.LayerShift + p.LayerCents/100.0;
    const key=(((note+this.Transpose+p.LayerShift)%12)+12)%12;
    return p.LayerShift + 12*Math.log2(1 + 1/(172.43*Math.pow(2,key/12.0)));
  }
  addTone(p, note, shift, part){
    this.tone[this.tones]=p; this.toneShift[this.tones]=shift; this.toneSecond[this.tones]=0; this.tonePart[this.tones++]=part;
    const l=this.layerOf(p); if (!l) return;
    this.tone[this.tones]=l; this.toneShift[this.tones]=shift+this.shiftOf(p,note); this.toneSecond[this.tones]=1; this.tonePart[this.tones++]=part;
  }
  collect(note){ this.tones=0; if (this.Current) this.addTone(this.Current, note, 0, -1); }

  push(note,vel){ this.pull(note); this.stack[this.stackCount]=note; this.stackVel[this.stackCount++]=vel; this.down[note]=1; }
  pull(note){
    this.down[note]=0; let w=0;
    for (let i=0;i<this.stackCount;i++) if (this.stack[i]!==note){ this.stack[w]=this.stack[i]; this.stackVel[w++]=this.stackVel[i]; }
    this.stackCount=w;
  }
  freeGroup(k){
    let best=0, bestRank=3, bestStamp=0;
    for (let i=0;i+k<=this.voices.length;i+=k){
      let rank=0, at=0;
      for (let j=i;j<i+k;j++){ const v=this.voices[j]; rank=Math.max(rank, v.Silent?0:(v.Key||v.Held)?2:1); at=Math.max(at,v.Stamp); }
      if (rank===0) return i;
      if (rank<bestRank || (rank===bestRank && at<bestStamp)){ best=i; bestRank=rank; bestStamp=at; }
    }
    return best;
  }
  move(v, note, from, shift){
    v.Note=note; v.Shift=shift; v.Target=note+this.Transpose+shift; v.Pitch=from+shift;
    v.Glide=1e9; // fara portamento in aceasta versiune: ajunge instant
  }
  begin(v, t, note, vel, from){
    v.Patch=this.tone[t]; v.Part=this.tonePart[t]; v.Second=!!this.toneSecond[t];
    v.Key=true; v.Held=false; v.Stamp=++this.stamp;
    this.move(v, note, from, this.toneShift[t]);
    v.BaseAtt=this.Velocity?((127-vel)*56/127)|0:0;
    v.VelAtt=v.BaseAtt;
    v.restart(); v.refresh(this.pitchOffset, this.Vibrato||this.ModWheel>0.05); v.keyOn(this.Knock);
  }
  noteOn(note, vel){
    if (note<0 || note>127) return;
    const start = this.SynchroArmed && (note<this.splitKey || this.fingers===2);
    if (this.bandActive && note<this.splitKey){ if (start) this.startRhythm(true); this.chordKey(note, true); return; }
    if (start) this.startRhythm(true);
    if (!this.Current) return;
    for (const x of this.voices) if (x.Note===note && (x.Key||x.Held)){ x.Key=false; x.Held=false; x.keyOff(); }
    this.push(note, vel);
    this.collect(note); if (this.tones===0) return;
    const first=this.freeGroup(this.tones);
    for (let i=0;i<this.tones;i++) this.begin(this.voices[first+i], i, note, vel, note+this.Transpose);
    this.lastPitch=note+this.Transpose;
  }
  noteOff(note){
    if (note<0 || note>127 || !this.down[note]) return;
    if (this.left[note]){ this.chordKey(note, false); return; }
    this.pull(note);
    for (const v of this.voices) if (v.Note===note && v.Key){ v.Key=false; if (this.pedal) v.Held=true; else v.keyOff(); }
  }
  allOff(){
    this.pedal=false; this.forgetChord(); this.stackCount=0; this.down.fill(0);
    for (const v of this.voices) if (v.Key||v.Held){ v.Key=false; v.Held=false; v.keyOff(); }
  }
  setPedal(on){ this.pedal=on; if (!on) for (const v of this.voices) if (v.Held){ v.Held=false; v.keyOff(); } }

  // ---- band (bas + acord) ----
  anyLeft(){ for (let i=0;i<128;i++) if (this.left[i]) return true; return false; }
  forgetChord(){ this.left.fill(0); this.chord=null; this.bandOff(); }
  bandOff(){ for (let t=0;t<4;t++) this.release(t); }
  release(t){ this.lastStep[t]='.'; const v=this.band[t]; if (v.Key){ v.Key=false; v.keyOff(); } }
  chordName(c){ return c.Root<0?"":c.Root+":"+c.Suffix; }
  strike(t, step){
    const p=ACCOMP[this.Pattern]; const v=this.band[t];
    v.Patch=this.Rom[t===0?p.bass:p.chord];
    v.VelAtt=t===0?p.bassAtt:p.chordAtt;
    v.Pitch=v.Target=(t===0)?this.chord.bass(step,this.Transpose):this.chord.voicing(this.Transpose)[t-1]+(step==='X'?12:0);
    v.Key=true; v.Second=false; v.step=0; v.Shift=0;
    v.refresh(this.TuneCents/100, false); v.keyOn(this.Knock); this.lastStep[t]=step;
  }
  bandStep(half, perBar){
    if ((!this.accomp) || this.chord===null) return;
    const p=ACCOMP[this.Pattern];
    for (let t=0;t<4;t++){
      const c=p.tracks[t][(Math.floor(half/perBar))%4][half%perBar];
      if (c==='.') this.release(t);
      else if (c!=='-') this.strike(t,c);
      else if (this.chordChanged && this.lastStep[t]!=='.' && this.lastStep[t]!==0) this.strike(t,this.lastStep[t]);
    }
    this.chordChanged=false;
  }
  chordKey(note, on){
    if (on && !this.anyLeft()) this.pressedAt=this.bandClock;
    this.left[note]=on?1:0; this.down[note]=on?1:0;
    const c=Chord.find(this.left, this.fingers===1);
    if (c!==null){ if (on || !this.Playing){ this.chordChanged = this.chord===null || this.chordName(this.chord)!==this.chordName(c); this.chord=c; } }
    else if (!this.Playing && !this.anyLeft()){ this.chord=null; this.bandOff(); }
    if (this.Playing || this.chord===null || !(on || this.chordChanged)) return;
    const fresh = this.bandClock - this.pressedAt < ChipRate*0.06;
    for (let t=fresh?0:1; t<4; t++) this.strike(t, t===0?'R':'x');
  }
  startRhythm(on){ this.Playing=on; this.SynchroArmed=false; this.filling=false; if (!on) this.Fill=false; this.StepIndex=-1; this.stepLeft=0; this.bandOff(); }
  setPattern(p){ this.bandOff(); this.Pattern=p; this.StepIndex=-1; }
  bandSample(pmStep, am){
    this.bandClock++; let sum=0;
    for (const v of this.band){
      if (!v.Patch) continue;
      if (v.Silent){ v.rest(this.counter, pmStep); continue; }
      const s=v.tick(this.counter, pmStep, am, false);
      sum += this.LoFi ? (s>>4)<<4 : s;
    }
    return sum;
  }

  chipSample(){
    this.counter=(this.counter+1)>>>0; this.pmPhase=(this.pmPhase+1)>>>0;
    if (++this.amPhase>=210*64) this.amPhase=0;
    const pmStep=(this.pmPhase>>10)&7; const ai=this.amPhase>>6; const am=(ai<105?ai:209-ai)>>3;
    if ((this.counter&31)===0){
      const vib=this.Vibrato||this.ModWheel>0.05; const off=this.pitchOffset;
      const idle=this.Current!==null; const second=idle?this.layerOf(this.Current):null;
      for (let n=0;n<this.voices.length;n++){
        const v=this.voices[n];
        if (v.Silent){ if (idle) v.Patch=(second!==null&&(n&1)===1)?second:this.Current; v.refresh(off,vib); continue; }
        if (!v.Patch) continue;
        v.advance(this.Knock);
        if (v.Pitch<v.Target) v.Pitch=Math.min(v.Target, v.Pitch+v.Glide);
        else if (v.Pitch>v.Target) v.Pitch=Math.max(v.Target, v.Pitch-v.Glide);
        v.refresh(off, vib);
      }
    }
    let melody=0;
    for (const v of this.voices){
      if (!v.Patch) continue;
      if (v.Silent){ v.rest(this.counter, pmStep); continue; }
      let s=v.tick(this.counter, pmStep, am, this.Sustain);
      if (this.LoFi) s=(s>>4)<<4;
      melody+=s;
    }
    if (this.Playing){
      this.stepLeft -= 1;
      if (this.stepLeft<=0){
        const p=RHYTHM[this.Pattern];
        this.secondHalf = this.StepIndex>=0 && !this.secondHalf;
        if (!this.secondHalf) this.StepIndex = (this.StepIndex+1) % (4*p.bar);
        if (!this.secondHalf && this.StepIndex%p.bar===0) this.filling=false;
        if (this.Fill){ this.filling=true; this.Fill=false; }
        const rows = this.filling ? p.fill : p.rows;
        if (!this.secondHalf) for (let d=0;d<5;d++) if (rows[d][this.StepIndex % rows[d].length]==='x') this.drums.hit(d);
        this.stepLeft += ChipRate*60/(this.Tempo * p.spb * 2);
        this.bandStep(this.StepIndex*2 + (this.secondHalf?1:0), p.bar*2);
      }
    }
    const drum=this.drums.tick(this.counter);
    this._m=melody; this._d=this.LoFi?((drum>>4)<<4):drum; this._c=this.bandSample(pmStep, am);
  }

  // scrie cadre stereo (canale separate), melodie + tobe + acompaniament
  render(outL, outR, frames){
    const step=ChipRate/this.outRate;
    const dg=1.4*0.36, dv=(this.DrumVolume*this.DrumVolume)/4096, av=(this.AccompVolume*this.AccompVolume)/4096;
    for (let n=0;n<frames;n++){
      this.frac+=step;
      while (this.frac>=1){
        this.frac-=1; this.chipSample();
        this.hm[this.hpos]=this.hm[this.hpos+Taps]=this._m/4096;
        this.hd[this.hpos]=this.hd[this.hpos+Taps]=this._d*dv + this._c*av;
        if (++this.hpos===Taps) this.hpos=0;
      }
      const k=((this.frac*Phases)|0)*Taps;
      let a=0,b=0; for (let t=0;t<Taps;t++){ const kk=this.kernel[k+t]; a+=this.hm[this.hpos+t]*kk; b+=this.hd[this.hpos+t]*kk; }
      a*=0.36;
      this.mel1+=this.lowA*(a-this.mel1);
      this.mel2+=this.lowB*(this.mel1-this.mel2);
      const mel=this.LoFi?this.mel2:a;
      this.low1+=this.lowA*(b*dg-this.low1); this.low2+=this.lowB*(this.low1-this.low2);
      let dry=mel+this.low2;
      // Stereo Symphonic: stanga = sunet + copie intarziata, dreapta = sunet - copie; 0,33-1,5 ms la ~2 Hz
      this.symBuf[this.symPos & this.symMask]=dry;
      let l=dry, r=dry;
      if (this.Symphonic){
        this.symPhase+=2*Math.PI*this.SymHz/this.outRate; if (this.symPhase>2*Math.PI) this.symPhase-=2*Math.PI;
        const ms=0.33 + (1.5-0.33)*0.5*(1-Math.cos(this.symPhase));
        const d=ms*0.001*this.outRate;
        const di=d|0; const fr=d-di;
        const i0=(this.symPos-di)&this.symMask, i1=(this.symPos-di-1)&this.symMask;
        const wet=this.symBuf[i0]*(1-fr)+this.symBuf[i1]*fr;
        l=dry + this.SymDepth*wet;
        r=dry - this.SymDepth*wet;
      }
      this.symPos++;
      const g=this.Volume*this.Volume;
      outL[n]=l*g; outR[n]=r*g;
    }
  }
}

// ---- Processor ----
class Pss270Processor extends AudioWorkletProcessor {
  constructor(options){
    super();
    this.eng=new Engine(sampleRate);
    const d=options.processorOptions||{};
    if (d.bank) this.installBank(d.bank, d.rom);
    this.port.onmessage=(e)=>this.onMsg(e.data);
  }
  installBank(bankData, romData){
    const mk=(o)=>{ const p=new Patch(); p.Name=o.n; p.R=Uint8Array.from(o.r); p.Octave=o.o|0; p.Volume=(o.v===undefined?15:o.v); p.Layer=(o.l===undefined?-1:o.l); p.LayerCents=o.c||0; p.LayerShift=o.s||0; p.Motion=o.m||0; return p; };
    this.eng.Rom=romData.map(mk);
    this.eng.Bank=bankData.map(mk);
  }
  onMsg(m){
    const e=this.eng;
    switch(m.t){
      case 'on': e.noteOn(m.note, m.vel|0||100); break;
      case 'off': e.noteOff(m.note); break;
      case 'sel': if (e.Bank && m.i>=0 && m.i<e.Bank.length) e.Current=e.Bank[m.i]; break;
      case 'alloff': e.allOff(); break;
      case 'ped': e.setPedal(!!m.v); break;
      case 'play': e.startRhythm(!!m.v); break;
      case 'pat': e.setPattern(m.i|0); break;
      case 'fill': e.Fill=true; break;
      case 'accomp': if (!!m.v!==e.accomp){ e.allOff(); e.accomp=!!m.v; } break;
      case 'fingers': if ((m.i|0)!==e.fingers){ e.allOff(); e.fingers=m.i|0; } break;
      case 'p': // parametri
        if (m.sym!==undefined) e.Symphonic=!!m.sym;
        if (m.symDepth!==undefined) e.SymDepth=m.symDepth;
        if (m.lofi!==undefined) e.LoFi=!!m.lofi;
        if (m.vol!==undefined) e.Volume=m.vol;
        if (m.transpose!==undefined) e.Transpose=m.transpose|0;
        if (m.sustain!==undefined) e.Sustain=!!m.sustain;
        if (m.vib!==undefined) e.Vibrato=!!m.vib;
        if (m.vel!==undefined) e.Velocity=!!m.vel;
        if (m.knock!==undefined) e.Knock=!!m.knock;
        if (m.tempo!==undefined) e.Tempo=m.tempo;
        if (m.drumvol!==undefined) e.DrumVolume=m.drumvol;
        if (m.accompvol!==undefined) e.AccompVolume=m.accompvol;
        if (m.sync!==undefined) e.SynchroArmed=!!m.sync;
        break;
    }
  }
  process(inputs, outputs){
    const out=outputs[0];
    const l=out[0], r=out[1]||out[0];
    this.eng.render(l, r, l.length);
    return true;
  }
}
registerProcessor('pss270', Pss270Processor);
