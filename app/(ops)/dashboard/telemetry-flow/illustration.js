// All data shown here is illustrative. Repaint only on resize or a scenario change.
export const modes={
    on:{caps:['Read every 3 s','5 snapshots per upload','HTTPS every 15 s','History & latest readings'],
        name:'One 15-second window',key:'System on · including low-temp cycling',
        labels:['0 s','3 s','6 s','9 s','12 s','15 s'],marks:['Read','Read','Read','Read','Read','Send'],
        result:'Matching receipt',note:'Only the five confirmed records leave the local queue.'},
    off:{caps:['System check every 3 s','Full snapshot every 60 s','HTTPS every 125 s','Typically 2 or 3 snapshots'],
        name:'First window after switch-off',key:'Verified System Off · example',
        labels:['0 s','60 s','120 s','125 s'],marks:['Read','Read','Read','Send'],
        result:'Resting mode',note:'Fast reads resume on System On or uncertain state.'},
    loss:{caps:['System on · read every 3 s','Keep unsent records','Upload unsuccessful','No new readings received'],
        name:'A missed upload',key:'System on · internet unavailable',
        labels:['0 s','3 s','6 s','9 s','12 s','15 s'],marks:['Keep','Keep','Keep','Keep','Keep','Failed'],
        result:'No receipt',note:'All five stay queued. Collection continues while space permits.'},
    back:{caps:['New readings continue','Up to 20 records per send','Check IDs before saving','Backfill by capture time'],
        name:'Recovery after 30 min offline',key:'Local outage test · not live',
        labels:['600','196','796','9m 45s'],marks:['Queued','New','Saved','To clear'],
        result:'Queue caught up',note:'All 796 records saved without duplicate IDs in the test.'}
  };

export function paintFlow(scene, ticks, mode, paused) {
  const NS='http://www.w3.org/2000/svg';
  const ink='var(--ink)',paper='var(--paper)',edge='var(--rim)',line='var(--hair)',face='var(--face)',blue='var(--send)',green='var(--back)',pale='var(--wash)',mint='var(--wash2)',gold='var(--gold)',warn='var(--orange)';
  const dark='color-mix(in srgb,var(--ink) 78%,var(--paper))';
  const group=(p,t)=>draw(p,'g',{transform:t});
  function draw(parent,name,attrs={}){
    const el=document.createElementNS(NS,name);
    for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));
    parent.appendChild(el);return el;
  }
  function path(p,d,fill='none',stroke=edge,w=1,extra={}){
    return draw(p,'path',{d,fill,stroke,'stroke-width':w,...extra});
  }
  const box=(p,x,y,width,height,fill=paper,stroke=edge,rx=2,w=.9)=>draw(p,'rect',{x,y,width,height,fill,stroke,rx,'stroke-width':w});
  const dot=(p,cx,cy,r,fill,stroke='none')=>draw(p,'circle',{cx,cy,r,fill,stroke,'stroke-width':.85});
  const oval=(p,cx,cy,rx,ry,fill,stroke=edge)=>draw(p,'ellipse',{cx,cy,rx,ry,fill,stroke,'stroke-width':.9});
  function label(p,x,y,t,color=ink,size=12,weight=500){
    const el=draw(p,'text',{x,y,'text-anchor':'middle','font-size':size,'font-family':'inherit',fill:color,'font-weight':weight});el.textContent=t;
  }
  function travel(g,d,color,sec,delay=0,r=3){
    if(paused)return;
    const ball=dot(g,0,0,r,color);
    draw(ball,'animateMotion',{dur:sec+'s',begin:'-'+delay+'s',repeatCount:'indefinite',path:d,calcMode:'linear'});
  }
  function module(g,x,num){
    const a=group(g,'translate('+x+' 0)');
    box(a,0,0,24,86,face,edge,2);
    box(a,3,4,18,5,num?green:blue,'none',1);
    for(let i=0;i<6;i++){
      const y=14+11.4*i;
      box(a,3,y,18,9,paper,line,1);
      for(const k of [7,16]){
        dot(a,k,y+4.4,2.25,face,edge);
        path(a,'M'+(k-1.2)+' '+(y+5.5)+'l2.4 -2.3','none',edge,.75);
      }
    }
  }
  function plc(g){
    const a=group(g,'matrix(1 .18 0 1 7 24)');
    path(a,'M0 1L20 -12H162L142 1Z',face);
    path(a,'M142 1L162 -12V73L142 86Z',face);
    for(let i=0;i<17;i++)path(a,'M'+(12+5*i)+' -2l10 -6','none',edge,.72);
    for(let i=0;i<9;i++)path(a,'M149 '+(6+i*7)+'l8 -5','none',edge,.75);
    box(a,0,0,142,86,paper,edge,2);
    path(a,'M88 0V86M88 0L108 -12M115 0L135 -12','none',edge);
    box(a,4,4,80,78,face,line,3);
    box(a,9,9,70,12,dark,'none',1.5);
    for(let i=0;i<5;i++)path(a,'M'+(14+4*i)+' 13v4','none',paper,1.35);
    dot(a,65,15,2.1,gold);dot(a,72,15,2.1,green);
    box(a,9,26,30,36,paper,edge,1.6);
    box(a,13,30,22,14,dark,'none',1);
    for(let j=0;j<5;j++)path(a,'M'+(16+j*4)+' 32v3','none',gold,1);
    box(a,13,47,22,11,dark,'none',1);
    path(a,'M18 52h12','none',paper,2);
    box(a,44,26,35,36,pale,edge,2);
    path(a,'M49 44h5l4 -8 6 16 4 -8h6','none',blue,1.7);
    for(let i=0;i<5;i++)path(a,'M47 '+(68+i*2.15)+'h27','none',edge,.7);
    module(a,90,0);module(a,116,1);
    const b=group(g,'matrix(1 .18 0 1 1 88)');
    path(b,'M0 0l10 -7h64l-10 7Z',face);
    path(b,'M64 0l10 -7v35l-10 7Z',face);
    box(b,0,0,64,35,paper,edge,3);
    box(b,4,4,56,27,dark,'none',2);
    path(b,'M11 10h8v6h-8v7h8M24 10h8v13h-8v-13M25 16h6','none',gold,1.65);
    dot(b,37,23,1.3,gold);
    for(let i=0;i<3;i++)dot(b,51,10+i*7,2,paper);
  }
  function disk(p,x,y,w,h,depth){
    const a=group(p,'translate('+x+' '+y+')');
    for(let j=depth-1;j>=0;j--){
      const dy=j*h;
      const b=group(a,'translate(0 '+dy+')');
      path(b,'M0 0v'+h+'c0 '+w*.23+' '+w+' '+w*.23+' '+w+' 0V0Z',j%2?face:paper,edge);
      oval(b,w/2,0,w/2,w*.17,face);
      dot(b,w*.78,w*.145+h*.43,w*.024,mode==='loss'?warn:green);
      dot(b,w*.86,w*.12+h*.43,w*.024,edge);
      path(b,'M'+w*.12+' '+(w*.113+h*.52)+'l'+w*.18+' '+w*.038,'none',edge,1);
    }
  }
  function local(g){
    disk(g,28,81,117,13,3);
    const count=mode==='off'?3:mode==='back'?6:5;
    for(let i=count-1;i>=0;i--){
      const a=group(g,'matrix(1 .22 -.58 .65 58 '+(9+i*6.4)+')');
      path(a,'M0 70h108l2 3H2ZM108 0l2 3v70l-2 -3Z',face,edge,.8);
      box(a,0,0,108,70,i?paper:pale,edge,2);
      box(a,6,6,96,58,paper,line,1);
      if(i===0){
        path(a,'M23 35H35Q42 35 42 26V21Q42 17 50 17H62M23 35H35Q42 35 42 44V49Q42 53 50 53H62M73 17H80Q87 17 87 25V35M73 53H80Q87 53 87 45V35','none',edge,1.25);
        for(const [x,y,c] of [[21,35,blue],[62,17,blue],[62,53,green],[87,35,green]]){
          box(a,x-9,y-7,18,14,c,'none',3);dot(a,x,y,2.9,paper);
        }
      }
    }
    for(let i=0;i<count;i++)box(g,56+i*10,114,7,4,i===count-1&&mode==='loss'?warn:blue,'none',1);
  }
  function web(g){
    const a=group(g,'matrix(1 .2 0 1 21 10)');
    path(a,'M0 0l4 -3h146l-4 3ZM146 0l4 -3v84l-4 3Z',face,edge);
    box(a,0,0,146,84,paper,edge,4);
    box(a,5,5,136,74,face,line,2);
    path(a,'M5 17H141','none',line,.8);
    [blue,green,gold].forEach((c,i)=>dot(a,11+i*6,11,1.6,c));
    path(a,'M32 11h33','none',edge,1.1);
    box(a,10,22,87,52,paper,line,2);
    for(let i=0;i<4;i++)path(a,'M16 '+(29+i*12)+'h75','none',line,.6);
    for(let i=0;i<6;i++)path(a,'M'+(18+i*14)+' 27v40','none',line,.6);
    if(mode!=='loss'){
      path(a,'M16 31L26 33L34 39L42 38L51 46L61 51L72 51L81 59L91 61','none',blue,2);
      path(a,'M16 43L26 48L34 51L42 59L51 57L61 64L72 55L81 52L91 39','none',green,1.7);
      dot(a,91,61,2.4,blue);dot(a,91,39,2.4,green);
    }else{
      path(a,'M16 31L26 33L34 39L42 38L51 46M16 43L26 48L34 51L42 59L51 57','none',edge,1.6);
      path(a,'M62 29v37','none',warn,1.3,{'stroke-dasharray':'2 3'});
      path(a,'M72 42l10 10m-10 0l10 -10','none',warn,2.2);
    }
    box(a,101,22,35,26,paper,line,2);
    dot(a,122,32,6,gold);
    path(a,'M111 41a3.8 3.8 0 0 1 .5 -7.6a5.6 5.6 0 0 1 11 .8a3.5 3.5 0 1 1 0 6.8Z',pale,edge,.8);
    for(let i=0;i<3;i++){
      dot(a,105,54+i*8,1.7,i===1?green:blue);
      path(a,'M111 '+(54+i*8)+'h22','none',edge,1);
    }
    path(a,'M0 84H146L126 107H-20Z',face,edge);
    path(a,'M-20 107h146l20 -23v3l-20 23H-20Z',paper,edge,.8);
    for(let i=0;i<3;i++)path(a,'M'+(13-3*i)+' '+(88+3*i)+'h114','none',edge,.8);
    path(a,'M43 97H84L78 104H37Z',paper,line,.8);
    disk(g,2,93,48,10,3);
  }
  function arrow(p,x1,y1,x2,y2,color,dashed=false,stop=false){
    const dx=x2-x1,dy=y2-y1,len=Math.hypot(dx,dy);
    const a=group(p,'translate('+x1+' '+y1+') rotate('+(Math.atan2(dy,dx)*180/Math.PI)+')');
    const d='M0 0H'+(stop?len*.45:len-2);
    path(a,d,'none',color,1.2,dashed?{'stroke-dasharray':'4 4'}:{});
    if(stop){
      path(a,'M'+(len*.6)+' -4l8 8m-8 0l8 -8','none',warn,2);
    }else path(a,'M'+(len-6)+' -4L'+len+' 0l-6 4','none',color,1.6);
    travel(a,d,color,dashed?2.3:1.8,.55,3.1);
    if(mode==='back'&&!dashed)travel(a,d,color,1.8,1.3,2.5);
  }
  function renderScene(){
    const w=Math.round(scene.getBoundingClientRect().width);if(!w)return;
    const narrow=w<=570,sp=w/3,artWidth=narrow?Math.min(170,.43*w):sp;
    const scale=Math.min(narrow ? .81 : 1.14,(artWidth-(narrow?2:47))/180);
    const step=narrow?Math.max(150,Math.round(144*scale+34)):0;
    const height=narrow?3*step:Math.ceil(145*scale+81);
    scene.style.height=height+'px';scene.setAttribute('viewBox','0 0 '+w+' '+height);
    scene.replaceChildren();
    const mid=narrow?artWidth*.5:sp*.5,cy=narrow?step*.5:(height-70)/2;
    for(const [i,paint] of [plc,local,web].entries()){
      const x=mid+(narrow?0:i*sp)-90*scale,y=cy+i*step-72*scale;
      paint(group(scene,'translate('+x+' '+y+') scale('+scale+')'));
    }
    const out=mode==='loss';
    if(!narrow){
      const c2=mid+sp,c3=mid+sp*2;
      const start=mid+79*scale+9,end=c2-73*scale-10;
      arrow(scene,start,cy,end,cy,blue);
      label(scene,(start+end)/2,cy-12,'Read',ink,11.5);
      const left=c2+63*scale+10,right=c3-69*scale-9;
      arrow(scene,left,cy-12,right,cy-12,blue,false,out);
      label(scene,(left+right)*.5,cy-24,out?'Offline':'HTTPS',ink,11.5);
      if(!out){
        const receiptStart=c3-88*scale-10,receiptEnd=c2+55*scale+10;
        arrow(scene,receiptStart,cy+18,receiptEnd,cy+18,green,true);
        label(scene,(receiptStart+receiptEnd)*.5,cy+35,'Receipt',ink,11.5);
      }
    }else{
      const hh=step/2-65*scale;
      arrow(scene,mid,step-hh+5,mid,step+hh-6,blue);
      arrow(scene,mid-10,step*2-hh+12,mid-10,step*2+hh-3,blue,false,out);
      if(!out)arrow(scene,mid+10,step*2+hh-3,mid+10,step*2-hh+12,green,true);
    }
    timeline();
  }
  function timeline(){
    const w=Math.round(ticks.getBoundingClientRect().width);if(!w)return;
    const m=modes[mode],last=m.labels.length-1,gap=mode==='back'?29:22;
    const x=i=>gap+i*(w-2*gap)/last;
    ticks.replaceChildren();ticks.setAttribute('viewBox','0 0 '+w+' 64');
    ticks.setAttribute('aria-label',m.labels.map((s,i)=>m.marks[i]+': '+s).join(', '));
    const d='M'+x(0)+' 32H'+x(last);
    path(ticks,d,'none',line,2);
    if(mode!=='back')travel(ticks,d,blue,mode==='off'?8:5,1.4,3);
    m.labels.forEach((s,i)=>{
      const end=i===last,xx=x(i),c=end?(mode==='loss'?warn:green):blue;
      label(ticks,xx,14,s,ink,w<350?11.5:13,600);
      if(end){
        const k=group(ticks,'translate('+xx+' 32)');
        box(k,-9,-9,18,18,c,'none',5);
        path(k,mode==='loss'?'M-4 -4L4 4M4 -4L-4 4':mode==='back'?'M-5 0l3 3 7 -7':'M0 5V-5M-4 -1L0 -5L4 -1','none',paper,1.7);
      }else{
        dot(ticks,xx,32,5.4,c);dot(ticks,xx,32,2,paper);
      }
      label(ticks,xx,57,m.marks[i],ink,w<350?11:12,400);
    });
  }

  renderScene();
}
