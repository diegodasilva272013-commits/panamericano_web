/* The approved mascot is cut into independently controlled parts; the face plane never moves. */
const ART = 1254;
const paths = {
  left: "M 113 625 L 228 572 L 271 545 Q 309 524 342 542 Q 373 558 371 600 Q 380 623 399 646 Q 416 688 381 725 L 345 747 L 346 766 L 308 804 L 166 824 L 111 752 Z",
  right: "M 965 493 L 1085 476 L 1153 580 L 1175 726 L 1132 786 L 1013 798 Q 975 787 961 748 Q 942 708 961 663 L 985 621 L 985 571 Z",
  leftShoe: "M 333 941 Q 375 930 418 951 Q 464 969 479 1017 L 489 1196 L 180 1200 L 170 1076 L 223 1022 Z",
  rightShoe: "M 534 970 Q 555 959 583 975 L 674 961 L 704 991 L 731 1011 L 864 1027 L 880 1199 L 507 1199 L 499 1071 Z",
  mouth: "M 493 558 Q 509 543 541 554 Q 592 584 635 595 Q 677 602 705 597 Q 719 597 735 619 Q 722 626 708 626 Q 691 672 645 711 Q 620 766 572 765 Q 532 763 512 688 Q 493 635 493 558 Z",
};

const ease = (t) => { t = Math.max(0, Math.min(1, t)); return t*t*(3-2*t); };
const pulse = (t,a,b,c,d) => ease((t-a)/(b-a))*ease((d-t)/(d-c));

export function greetingPose(ms, energy, shape) {
  const t = Math.max(0, ms);
  const wave = pulse(t, 0, 260, 910, 1380);
  const offer = pulse(t, 980, 1560, 2140, 2750);
  const agree = pulse(t, 2210, 2660, 3240, 3800);
  const tap = pulse(t, 150, 340, 412, 570);
  const vowel = shape ?? (.26 + Math.max(0, Math.min(1, energy)) * .73);
  return {
    wave,
    left: wave * (13 + 12 * Math.sin(t / 106)) - offer * 5,
    right: offer * -12 + agree * -19,
    leftShoe: tap * 3.7,
    rightShoe: agree * 1.4,
    mouth: Math.max(.15, Math.min(1.17, vowel)),
  };
}

export function createMascotPuppet(output, source, sheet) {
  if (!output || !source.naturalWidth) return null;
  const size = 800, u = size / ART;
  const makeCanvas = () => {const el = document.createElement("canvas"); el.width = el.height = size; return el; };
  output.width = output.height = size;
  const ctx = output.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingQuality = "high";
  const plate = makeCanvas(), base = plate.getContext("2d", {willReadFrequently:true});
  base.setTransform(u,0,0,u,0,0);
  base.imageSmoothingQuality = "high";
  base.drawImage(source, 0, 0, ART, ART);
  const layers = Object.fromEntries(Object.entries(paths).map(([name,d])=>{
    const piece=makeCanvas(), p=piece.getContext("2d");
    p.setTransform(u,0,0,u,0,0);
    p.imageSmoothingQuality="high";
    p.clip(new Path2D(d));
    p.drawImage(source,0,0,ART,ART);
    return [name,piece];
  }));
  const sprites = {};
  const loadSprite = (key,d) => {
    const asset=makeCanvas(), ac=asset.getContext("2d");ac.setTransform(u,0,0,u,0,0);
    ac.imageSmoothingQuality="high";ac.clip(new Path2D(d));ac.drawImage(sheet,0,0,ART,ART);sprites[key]=asset;
  };
  if(sheet?.naturalWidth){
    loadSprite("wave","M 69 215 Q 35 176 76 137 Q 99 116 142 142 Q 122 101 154 78 Q 186 60 228 98 Q 255 60 286 83 Q 325 99 313 166 L 302 222 Q 355 175 384 207 Q 419 241 375 274 L 302 321 L 279 363 L 218 397 L 139 391 L 102 365 L 102 311 Z");
    loadSprite("closed","M 867 584 Q 882 545 930 549 Q 985 553 1027 576 Q 1094 597 1143 592 Q 1180 586 1196 611 Q 1209 654 1161 676 Q 1107 712 1034 705 Q 966 692 912 650 Q 874 632 867 603 Z");
    loadSprite("middle","M 472 565 Q 487 525 523 535 Q 564 538 610 566 Q 663 592 718 581 Q 761 577 790 608 Q 794 640 765 661 Q 728 707 652 721 Q 583 720 538 688 Q 482 649 472 604 Z");
  }
  base.globalCompositeOperation = "destination-out";
  for (const [part,d] of Object.entries(paths)) if (part !== "mouth") base.fill(new Path2D(d));
  base.globalCompositeOperation = "source-over";

  // Paint just the hidden red section of the chassis that can be revealed by the left glove.
  base.save();
  base.clip(new Path2D(paths.left));
  const fill = base.createLinearGradient(228,593,390,820);
  fill.addColorStop(0,"#980d05"); fill.addColorStop(.19,"#ef1a0b"); fill.addColorStop(.56,"#c71209"); fill.addColorStop(1,"#780a05");
  base.fillStyle=fill;
  base.fill(new Path2D("M 241 507 Q 226 551 241 598 Q 254 659 298 740 Q 340 798 411 837 L 453 627 L 420 515 Z"));
  base.restore();

  // Remove the original mouth on the base, softly interpolating only the covered cheek pixels.
  const mask=makeCanvas(), mc=mask.getContext("2d",{willReadFrequently:true});
  mc.setTransform(u,0,0,u,0,0); mc.fill(new Path2D(paths.mouth));
  const region={x:Math.floor(484*u),y:Math.floor(537*u),w:Math.ceil(258*u),h:Math.ceil(238*u)};
  const matte=mc.getImageData(region.x,region.y,region.w,region.h).data;
  const patch=base.getImageData(region.x,region.y,region.w,region.h);
  const pix=patch.data,W=region.w,H=region.h;
  const active=[];
  for(let y=1;y<H-1;y++)for(let x=1;x<W-1;x++){
    const at=(y*W+x)*4;
    if(matte[at+3]<12)continue;
    let a=x,b=x;
    while(a>0 && matte[(y*W+a)*4+3]>0)a--;
    while(b<W-1 && matte[(y*W+b)*4+3]>0)b++;
    const f=(x-a)/Math.max(1,b-a);
    for(let c=0;c<3;c++)pix[at+c]=pix[(y*W+a)*4+c]*(1-f)+pix[(y*W+b)*4+c]*f;
    active.push(at);
  }
  const vals=new Float32Array(pix);
  for(let k=0;k<46;k++)for(const at of active)for(let c=0;c<3;c++){
    const p=at+c; vals[p]=(vals[p-4]+vals[p+4]+vals[p-W*4]+vals[p+W*4])*.25;
  }
  for(const at of active)for(let c=0;c<3;c++)pix[at+c]=vals[at+c];
  base.putImageData(patch,region.x,region.y);

  let prior="";
  const draw=(part,x,y,degrees)=>{
    ctx.save();ctx.translate(x,y);ctx.rotate(degrees*Math.PI/180);
    ctx.drawImage(layers[part],-x,-y,ART,ART);ctx.restore();
  };
  return (pose={})=>{
    const {left=0,right=0,leftShoe=0,rightShoe=0,mouth=1,wave=0}=pose;
    const signature=[left,right,leftShoe,rightShoe,mouth,wave].map(n=>n.toFixed(2)).join(":");
    if(signature===prior)return;
    ctx.setTransform(u,0,0,u,0,0);ctx.clearRect(0,0,ART,ART);
    if(signature==="0.00:0.00:0.00:0.00:1.00:0.00") {
      ctx.drawImage(source,0,0,ART,ART);
    } else {
      ctx.drawImage(plate,0,0,ART,ART);
      draw("leftShoe",400,973,leftShoe);
      draw("rightShoe",614,987,rightShoe);
      // Sleeves underneath the rigid gloves, the shoulder stays anchored.
      if (Math.abs(right)>.05){
        ctx.save();ctx.translate(918,746);ctx.rotate(right*Math.PI/180);
        const g=ctx.createLinearGradient(30,-34,40,35);
        g.addColorStop(0,"#a9120a");g.addColorStop(.48,"#d9180d");g.addColorStop(1,"#65090a");
        ctx.fillStyle=g;ctx.beginPath();ctx.ellipse(46,0,55,28,-.22,0,2*Math.PI);ctx.fill();ctx.restore();
      }
      draw("right",921,744,right);
      if(sprites.wave && wave > .26){
        const wrist={x:219-wave*30,y:742-wave*51};
        const sleeve=ctx.createLinearGradient(231,636,299,762);
        sleeve.addColorStop(0,"#f52815");sleeve.addColorStop(.54,"#c5120c");sleeve.addColorStop(1,"#74100a");
        ctx.strokeStyle=sleeve;ctx.lineWidth=91;ctx.lineCap="round";
        ctx.beginPath();ctx.moveTo(298,685);ctx.quadraticCurveTo(241,704,wrist.x,wrist.y);ctx.stroke();
        ctx.save();ctx.translate(wrist.x,wrist.y);ctx.rotate((-20 + left*1.14)*Math.PI/180);
        const turn=ease((wave-.25)/.4);
        ctx.scale(.77*(.74+.26*turn),.77);ctx.drawImage(sprites.wave,-196,-350,ART,ART);ctx.restore();
      } else draw("left",370,690,left);
      ctx.save();
      if(sprites.closed && mouth < .31) {
        ctx.translate(508,558);ctx.rotate(4.2*Math.PI/180);ctx.scale(.758,.69 + mouth*.17);
        ctx.drawImage(sprites.closed,-906,-581,ART,ART);
      } else if(sprites.middle && mouth < .60) {
        ctx.translate(508,559);ctx.rotate(2.4*Math.PI/180);ctx.scale(.796,.50+mouth*.37);
        ctx.drawImage(sprites.middle,-510,-567,ART,ART);
      } else {
        ctx.translate(505,559);
        ctx.transform(1,.247*(1-mouth),0,mouth,0,0);
        ctx.drawImage(layers.mouth,-505,-559,ART,ART);
      }
      ctx.restore();
    }
    prior=signature;
    output.dataset.pose=signature;
  };
}
