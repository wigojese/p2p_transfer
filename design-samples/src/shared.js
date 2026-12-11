/* Shared by the variants: the hero grid and the sample transfer states. Nothing reads or sends files. */
const query=new URLSearchParams(location.search);
/* offer sending by device, never by window width; ?phone imitates a phone */
const noSend=query.has('phone')||navigator.userAgentData?.mobile===true||!matchMedia('(any-pointer: fine)').matches;
const asReceiver=query.has('receive');
const ROLE=noSend||asReceiver?'recv':'send';
document.documentElement.classList.add(noSend?'nosend':'cansend');
const reduce=matchMedia('(prefers-reduced-motion: reduce)');

const FILE='<svg class="ico" viewBox="0 0 18 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 1h9l5 5v13H2z"/><path d="M11 1v5h5"/></svg>';
const DIR='<svg class="ico" viewBox="0 0 18 20" fill="currentColor" aria-hidden="true"><path d="M0 3h7l2 3h9v12H0z"/></svg>';
const FILES=[[0,'Ceremony master.mov','118.4 GB'],[0,'Reception master.mov','96.0 GB'],[1,'Color graded timeline, 214 files','61.7 GB'],[1,'Audio stems, 36 files','21.3 GB'],[0,'Stills.zip','1.8 GB'],[0,'Delivery notes.pdf','2.1 MB']];
const fileList=()=>`<ul class="files">${FILES.map(f=>`<li>${f[0]?DIR:FILE}<span class="name">${f[1]}</span><span class="size">${f[2]}</span></li>`).join('')}</ul><p><b>6 items, 299.2 GB</b></p>`;

const btn=(act,label,primary)=>`<button type="button" class="btn${primary?' p':''}" data-flow="${act}">${label}</button>`;
const row=(...b)=>`<div class="row">${b.join('')}</div>`;

function transferBody(mode){
  const sending=ROLE==='send';
  if(mode==='finishing')return `<h2>${sending?'They are finishing the save':'Saving to your folder'}</h2><p class="lede">The browser is writing the last file to disk. For large files this can take a while, and it can’t be measured.</p>${row(btn('complete','Sample: saving finishes'))}`;
  if(mode==='confirm')return `<h2>Cancel this transfer?</h2><p>${sending?'They keep the 1 file already saved. The other 5 will not arrive.':'The 1 saved file stays in your folder. The unfinished file is discarded.'}</p>${row(btn('resume','Keep going',true),btn('stop','Cancel transfer'))}`;
  const held=mode!=='moving';
  const cells=Array.from({length:150},(_,i)=>`<i class="${i<92?'v':i<94?(held?'h':'r'):''}"></i>`).join('');
  const head={moving:sending?'Sending':'Receiving',paused:'Paused',lost:'Connection interrupted. Reconnecting…'}[mode];
  const note={moving:sending?'Keep this computer on and Passage open.':'Keep this tab open. If it closes, the unfinished file starts again.',paused:'Nothing is lost while both sides stay open.',lost:'Nothing to do. It continues from the last saved piece.'}[mode];
  const actions=mode==='moving'?[btn('pause','Pause'),btn('confirm','Cancel transfer'),btn('drop','Sample: connection drops'),btn('finishing','Sample: all data arrives')]
    :mode==='paused'?[btn('resume','Resume',true),btn('confirm','Cancel transfer')]
    :[btn('resume','Sample: connection returns'),btn('confirm','Cancel transfer')];
  return `<p class="status" role="status">${held?`<span class="mark" aria-hidden="true">${mode==='paused'?'II':'!'}</span>`:''}${head}</p>
    <div class="big">184.6<small>GB</small></div><p>of 299.2 GB</p>
    <div class="map" role="progressbar" aria-label="Transfer progress" aria-valuenow="62" aria-valuemin="0" aria-valuemax="100" aria-valuetext="62 percent, 184.6 of 299.2 gigabytes">${cells}</div>
    <p class="key" aria-hidden="true"><span><i class="v"></i>Checked</span>${held?'<span><i class="h"></i>On hold</span>':'<span><i class="r"></i>Moving now</span>'}<span><i></i>Still to come</span></p>
    <dl class="stats"><div><dt>Speed now</dt><dd>${held?'0 MB/s':'12 MB/s'}</dd></div><div><dt>Time left, estimate</dt><dd>${held?'unknown':'about 2 h 40 min'}</dd></div><div><dt>Files saved</dt><dd>1 of 6</dd></div></dl>
    <p class="muted">${note}</p>${row(...actions)}`;
}

const SAMPLE_NOTE='<p class="muted">Sample data. No files are read or sent.</p>';
const STEPS={
send:[
  {name:'Files',done:'6 items, 299.2 GB',mine:()=>`<h2>Ready to send</h2>${fileList()}<p class="muted">Names and sizes only. Nothing is uploaded.</p>${row(btn('next','Continue',true))}`,theirs:['Nothing yet','They don’t know about this transfer until you send them a link.']},
  {name:'Who',done:'One person, approved by you',mine:()=>`<h2>Who can receive it?</h2><p>One person, with a link only you create.</p><label class="field"><span>Your name (optional)</span><input type="text" value="Nino" autocomplete="off"></label><p class="muted">They see this as a name you typed. It is not verified.</p><label class="check"><input type="checkbox" checked><span><b>Ask me before sending</b><span class="muted">You compare a code first. If you turn this off, whoever opens the link first gets the files.</span></span></label>${row(btn('next','Create link',true),btn('back','Back'))}`,theirs:['Nothing yet','No link exists.']},
  {name:'Link',done:'Link shared',mine:()=>`<h2>Send them this link</h2><label class="field"><span>Private link</span><input type="text" readonly value="https://example.invalid/r#1.sample-room.sample-secret"></label><p class="muted">Anyone who can read the message with this link can use it. It stops working in 24 hours if nobody accepts.</p>${row(btn('copy','Copy link',true),btn('next','Sample: they open it'))}`,theirs:['The link','They open it and press Connect. Nothing about the files is shown yet.']},
  {name:'Code',done:'Code 482 913 matched',mine:()=>`<h2>Does their code match?</h2><p>Ask them to read you the code on their screen.</p><p class="code" aria-label="Code 4 8 2, 9 1 3">482 913</p><p class="muted">Check by phone or in person.</p>${row(btn('next','It matches, send',true),btn('mismatch','It doesn’t match'))}`,theirs:['482 913','Their screen asks them to read this code to you.']},
  {name:'Transfer',done:'299.2 GB sent',mine:transferBody,theirs:['Saving as it arrives','Each piece is checked before it counts.']},
  {name:'Done',mine:()=>`<h2>Saved on their computer</h2><div class="big">299.2<small>GB</small></div><p class="lede">6 items. Every piece matched what you sent.</p>${row(btn('restart','Send something else',true))}`,theirs:['6 files in their folder','Checked and saved.']}
],
recv:[
  {name:'Open',done:'Connected directly',mine:()=>`<h2>Someone wants to send you files</h2><p class="lede">Press Connect to reach their computer. You see what it is before anything is saved.</p><p class="muted">Connecting shows them your IP address. Receiving on a phone has not been tested.</p>${row(btn('next','Connect',true))}`,theirs:['Waiting','Their link is open and unused.']},
  {name:'Code',done:'Sender approved you',mine:()=>`<h2>Read this code to the sender</h2><p class="code" aria-label="Code 4 8 2, 9 1 3">482 913</p><p class="muted">Say it by phone or in person. Nothing about the files is shown until they approve.</p>${row(btn('next','Sample: they approve',true),btn('mismatch','Sample: they refuse'))}`,theirs:['482 913','They compare it with what you say.']},
  {name:'Review',done:'Accepted 299.2 GB',mine:()=>`<h2>Nino wants to send you 299.2 GB</h2><p class="muted">“Nino” is a name the sender typed. It is not verified.</p>${fileList()}<p class="muted">You need 299.2 GB of free space.</p>${row(btn('next','Accept and choose folder',true),btn('stop','Decline'))}`,theirs:['Approved','Waiting for you to accept.']},
  {name:'Folder',done:'Saving to D:\\Footage',mine:()=>`<h2>Saving to D:\\Footage</h2><p class="lede">The browser asks you to let this page edit the folder.</p><p class="muted">Delivery notes.pdf already exists, so the new one is saved as Delivery notes (2).pdf.</p>${row(btn('next','Start receiving',true),btn('back','Back'))}`,theirs:['Accepted','Sending starts when you do.']},
  {name:'Transfer',done:'299.2 GB received',mine:transferBody,theirs:['Sending','Their computer stays on until it finishes.']},
  {name:'Done',mine:()=>`<h2>Saved to D:\\Footage</h2><div class="big">299.2<small>GB</small></div><p class="lede">Checked and saved.</p><p class="muted">Checked means each piece matched what was sent. It does not mean the files are safe to open.</p>${row(btn('restart','Back to the start',true))}`,theirs:['Saved','The transfer is complete.']}
]}[ROLE];
const TRANSFER=4;

/* One small state machine; each variant decides how a change looks. */
function createFlow(render,onExit){
  const s={i:0,mode:'moving',ended:null,approve:true};
  const go=(i,dir)=>{s.i=i;s.mode='moving';s.ended=null;render(s,dir)};
  const acts={
    next(){if(ROLE==='send'&&s.i===2&&!s.approve)return go(TRANSFER,1);go(s.i+1,1)},
    back(){go(Math.max(0,s.i-1),-1)},
    pause(){s.mode='paused';render(s,0)},
    resume(){s.mode='moving';render(s,0)},
    drop(){s.mode='lost';render(s,0)},
    confirm(){s.mode='confirm';render(s,0)},
    finishing(){s.mode='finishing';render(s,0)},
    complete(){go(TRANSFER+1,1)},
    mismatch(){s.ended=ROLE==='send'?['Nothing was sent','The connection was closed and the link no longer works. Someone else may have seen it.']:['The sender didn’t approve','No files were sent to you.'];render(s,1)},
    stop(){s.ended=['This transfer has ended','Files already saved stay where they are.'];render(s,1)},
    restart(){s.i=0;s.mode='moving';s.ended=null;onExit()},
    copy(el){el.textContent='Copied (sample)'}
  };
  document.addEventListener('click',e=>{const el=e.target.closest('[data-flow]');if(el){e.preventDefault();acts[el.dataset.flow](el)}});
  document.addEventListener('change',e=>{if(e.target.closest('.check'))s.approve=e.target.checked});
  return {state:s,start(){go(0,1)},go};
}
const stepHTML=s=>s.ended?`<div class="step"><span class="mark" aria-hidden="true">!</span><h2>${s.ended[0]}</h2><p>${s.ended[1]}</p>${row(btn('restart','Back to the start',true))}</div>`
  :`<div class="step">${STEPS[s.i].mine(s.mode)}</div>`;
/* move focus to the new heading so keyboard and screen reader users follow the change */
function focusStep(root){const h=root.querySelector('h2,.status');if(h){h.tabIndex=-1;h.focus({preventScroll:true})}}

/* interactive 40px grid: direct DOM updates, nothing re-renders */
function setupGrid(hero){
  const grid=document.createElement('div');grid.className='grid';grid.setAttribute('aria-hidden','true');hero.prepend(grid);
  let cols=0,active=null;
  new ResizeObserver(()=>{
    const w=hero.clientWidth,rows=Math.ceil(hero.clientHeight/40);cols=Math.ceil(w/40);
    grid.style.gridTemplateColumns=`repeat(${cols},40px)`;
    const need=cols*rows;
    while(grid.childElementCount>need)grid.lastChild.remove();
    while(grid.childElementCount<need)grid.append(document.createElement('i'));
    active=null;for(const c of grid.children)c.style.cssText='';
  }).observe(hero);
  const fade=()=>{if(!active)return;active.style.transition='background-color 900ms ease-out';active.style.backgroundColor='transparent';active=null};
  const light=e=>{
    const r=hero.getBoundingClientRect();
    const cell=grid.children[Math.floor((e.clientY-r.top)/40)*cols+Math.floor((e.clientX-r.left)/40)];
    if(!cell||cell===active)return;
    fade();active=cell;cell.style.transition='none';cell.style.backgroundColor='var(--hit)';
  };
  hero.addEventListener('pointermove',e=>{if(e.pointerType!=='touch'&&!reduce.matches)light(e)});
  hero.addEventListener('pointerleave',fade);
  hero.addEventListener('pointerdown',e=>{if(e.pointerType==='touch'&&!reduce.matches){light(e);setTimeout(fade,200)}});
}
/* ?receive shows the recipient's steps on a computer; leaving them reloads the ordinary page */
if(asReceiver){
  const leave=()=>location.assign(location.pathname);
  addEventListener('load',()=>document.querySelector('.hashero [data-start]').click());
  document.addEventListener('click',e=>{if(e.target.closest('#close,[data-flow="restart"]')){e.stopImmediatePropagation();leave()}},true);
  addEventListener('keydown',e=>{if(e.key==='Escape')leave()});
}
['dragover','drop'].forEach(t=>addEventListener(t,e=>e.preventDefault()));
