const fs=require('node:fs')
const pages=[
['Welcome','Your kitchen, in season','Make dinner with what you have.','Explore Kitchen Mate',1,'Know your pantry|Track dates;Cook what’s fresh|Find recipes;Shop with a plan|Build a list','kitchen_hero'],
['Sign in','Keep your kitchen in sync','Choose how to start your pantry.','Continue with Google',2,'Browse as guest|This device;Sync your pantry|Google;Review your data|Settings','onboarding_welcome'],
['Dashboard','Good morning','Three ingredients are due soon.','See what to use first',5,'Pantry|24 items;Shopping list|6 items;This month|₹2,340','kitchen_hero'],
['My Kitchen','My kitchen','See what’s in each storage zone.','Open pantry',4,'Fridge|12 items;Freezer|4 items;Cupboard|8 items','kitchen_hero'],
['Pantry','Pantry','24 items across three zones.','Scan an item',8,'Fresh milk|1 litre;Tomatoes|500 g;Spinach|1 bunch','empty_pantry'],
['Use first','Use first','Plan tonight’s meal around spinach.','Find a recipe',9,'Spinach|Today;Fresh milk|Tomorrow;Tomatoes|In 2 days','food_rescue_hero'],
['Groceries','Shopping list','6 items · Estimated total ₹480','Check budget',11,'Toor dal · 1 kg|₹160;Rice · 2 kg|₹220;Curd · 2 cups|₹100','empty_cart'],
['Maya','Ask Maya','English  /  தமிழ்  /  Tanglish','Start voice preview',7,'What can I cook?|Recipes;Check expiry dates|Use first;Conversation history|Review','maya_portrait'],
['Scanner','Scan food','Keep the label inside the frame.','Review scan',4,'Choose a photo|Gallery;Check name and date|Review;Save after confirmation|Pantry','empty_pantry'],
['Recipes','Cook with what you have','Start with spinach and rice.','See missing ingredients',6,'Spinach dal|25 min;Tomato rice|20 min;Vegetable upma|15 min','food_rescue_hero'],
['Food waste','Waste & rescue','Review what left your pantry.','Review at-risk items',5,'Used this week|12 items;Discarded|2 items;Value at risk|₹85','meal_planner_hero'],
['Budget','Monthly budget','₹2,340 spent of ₹4,000.','View spending trends',12,'Remaining|₹1,660;Planned basket|₹480;After this basket|₹1,180','empty_cart'],
['Analytics','Kitchen insights','Your spending over four weeks.','Explore food waste',10,'Fresh produce|₹980;Grains|₹820;Dairy|₹540','meal_planner_hero'],
['Notifications','Notifications','Two reminders need attention.','Review expiry dates',5,'Spinach expires today|Now;Milk expires tomorrow|1 h ago;Weekly digest|Yesterday','empty_use_first'],
['Profile','Your profile','Manage your kitchen preferences.','Open settings',15,'Language|English;Diet preferences|Vegetarian;Allergies|Review','maya_portrait'],
['Settings','Settings','Choose how Kitchen Mate helps.','Manage reminders',13,'Voice privacy|On;Appearance|System;Cloud sync|Review','onboarding_welcome']]
const sizes=[1440,834,390],states=['Default','Loading','Empty','Error','Success']
const links=[[3,9,6],[3,2,15],[4,6,11],[4,4,4],[5,5,5],[9,9,9],[11,11,11],[9,5,7],[8,8,4],[6,6,6],[12,12,5],[12,6,6],[11,11,11],[5,5,12],[15,15,15],[7,15,1]]
const files={}
function asset(n){if(!files[n])files[n]='data:image/webp;base64,'+fs.readFileSync('../../public/assets/canva/'+n+'.webp').toString('base64');return files[n]}
const forest='#183F32',ink='#202F29',sage='#E3EFE2',accent='#126548',muted='#50655A',white='#FFFFFF'
const logo=fs.readFileSync('../../public/assets/canva/kitchen_mate_mark.svg','utf8').replace('<svg ','<svg width="36" height="36" ')
function frame(i,w,state=0){
let [name,title,sub,action,next,items,pic]=pages[i],m=w<600,d=w>1100,x=d?286:m?18:44,b=w-x-(d?56:x),h=m?844:940
let rect=(x,y,w,h,c,r=16)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}"/>`
let t=(x,y,v,s=16,c=ink,k=500,a='start')=>`<text x="${x}" y="${y}" font-size="${s}" font-weight="${k}" fill="${c}" text-anchor="${a}">${v.replaceAll('&','&amp;')}</text>`
let go=(j,body,label=pages[j][0])=>`<a href="#${j}" aria-label="${label}">${body}</a>`
let z=rect(0,0,w,h,'#FAF8F1',0)+rect(0,0,d?232:w,d?h:76,white,0)+go(0,'<g transform="translate(20 20)">'+logo+'</g>'+t(66,45,'Kitchen Mate',20,forest,750))
if(d)pages.forEach(([n],j)=>{let y=88+j*49;z+=go(j,rect(12,y,208,44,i===j?sage:white,10)+t(30,y+28,n,15,i===j?accent:muted,i===j?700:500))})
else [2,4,7,6,15].forEach((j,k)=>{let a=w/5;z+=go(j,rect(a*k,h-68,a,68,i===j?sage:white,0)+t(a*(k+.5),h-29,['Home','Pantry','Maya','Cart','Settings'][k],14,forest,650,'middle'))})
z+=t(x,d?62:116,'KITCHEN MATE   /   '+name.toUpperCase(),12,accent,700)+go(13,t(w-(d?56:x),d?62:46,'Inbox (2)',14,accent,650,'end'))
let y=d?104:144,hh=m?282:300
z+=rect(x,y,b,hh,forest,22)
let px=m?x+b-94:x+b*.60,py=m?y+16:y,pw=m?78:b*.40,ph=m?78:hh
z+=`<clipPath id="photo">${rect(px,py,pw,ph,white,m?39:22)}</clipPath>`
if(i===12){[410,620,530,780].forEach((v,k)=>{let a=px+pw*(.08+k*.22),bh=v*(m?.065:.23);z+=rect(a,py+ph-24-bh,pw*.15,bh,'#B8DDBB',4)+t(a,py+ph-7,m?String(k+1):'₹'+v,12,white)})}
else z+=`<image href="${asset(pic)}" x="${px}" y="${py}" width="${pw}" height="${ph}" preserveAspectRatio="xMidYMid slice" clip-path="url(#photo)"/>`
if(i===8){
  let a=px+pw*.15,r=py+ph*.18
  z+=rect(a,r,pw*.70,ph*.64,white,6)
  for(let k=0;k<26;k++)z+=rect(a+pw*(.045+k*.024),r+ph*.1,pw*(k%3===0?.018:.009),ph*.4,ink,0)
}
if(i===11){
  z+=rect(px,py,pw,ph,forest,0)
  let rad=m?29:92
  z+='<g transform="translate('+(px+pw/2)+' '+(py+ph/2)+')"><circle r="'+rad+'" fill="none" stroke="#42705B" stroke-width="'+rad*.18+'"/><circle r="'+rad+'" fill="none" stroke="#C7EBAF" stroke-width="'+rad*.18+'" pathLength="100" stroke-dasharray="58.5 41.5" transform="rotate(-90)"/>'+t(0,m?5:10,'58.5%',m?14:36,white,700,'middle')+'</g>'
}
if(i===7){
  ;[12,20,33,22,42,16,28,12].forEach((v,k)=>{z+=rect(x+(m?20:32)+k*10,y+(m?52:38)-v/2,5,v,sage,3)})
}
let pad=m?18:32
z+=t(x+pad,y+(m?128:99),title,m?23:d?37:29,white,700)+t(x+pad,y+(m?162:140),sub,m?14:17,sage)
z+=go(next,rect(x+pad,y+hh-84,m?b-36:280,54,sage,14)+t(x+pad+18,y+hh-50,action,16,forest,700)+t(x+pad+(m?b-60:254),y+hh-50,'→',19,forest,700),action)
y+=hh+49
z+=t(x,y,['How it works','Account options','At a glance','Storage zones','All items','Expiry timeline','Basket summary','Quick actions','Scan steps','Suggested meals','This week','December','By category','Recent activity','Preferences','Controls'][i],21,forest,700)
items.split(';').forEach((row,k)=>{let [a,c]=row.split('|'),v=y+18+k*(m?78:89);z+=go(links[i][k],rect(x,v,b,m?70:80,white,15)+rect(x+14,v+15,5,m?40:50,k===0?accent:'#B8D4BC',3)+t(x+32,v+(m?41:47),a,m?14:18,ink,650)+t(x+b-20,v+(m?41:47),c,m?13:16,accent,600,'end'),a)})
return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Inter,Arial,sans-serif">${z}</svg>`
}
fs.mkdirSync('frames',{recursive:true})
pages.forEach(([n],i)=>sizes.forEach(w=>fs.writeFileSync('frames/'+String(i+1).padStart(2,'0')+'-'+n.replaceAll(' ','-')+'-'+w+'.svg',frame(i,w))))
const feedback=[
['No featured items','Explore the pantry','Welcome to Kitchen Mate'],
['No connected account','Continue as guest','Account connected'],
['Your pantry is empty','Add your first item','Dashboard updated'],
['No storage zones in use','Add an item','Zone updated'],
['No items match','Clear filters','Item saved'],
['Nothing expires soon','See your pantry','Reminder updated'],
['Your basket is empty','Browse recipes','Basket saved'],
['No conversations yet','Try a kitchen command','Voice preview · Listening…'],
['No photo selected','Choose a photo','Ready for review'],
['No matching recipes','Change filters','Ingredients reviewed'],
['No discards recorded','See your pantry','Entry recorded'],
['No limit set','Set a monthly limit','Limit saved'],
['No purchases recorded','View groceries','Report refreshed'],
['You’re all caught up','Manage alerts','Marked as read'],
['Preferences not set','Review preferences','Profile saved'],
['No custom settings','Use defaults','Settings saved']]
const errors=['Page unavailable','Sign-in interrupted','Couldn’t refresh dashboard','Zones unavailable','Couldn’t save item','Reminder unavailable','Basket update failed','Microphone unavailable','Label unclear','Recipe search unavailable','Entry not saved','Limit not saved','Report unavailable','Inbox offline','Changes not saved','Settings not saved']
const targets=[4,3,8,8,4,4,9,7,8,9,4,11,6,15,14,15]
const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Kitchen Mate · Prototype</title>
<style>*{box-sizing:border-box}body{margin:0;background:#e5e9e4;color:#183f32;font:15px Arial}header{display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;padding:12px;background:#183f32;color:white}select,button{font:inherit;padding:10px;border:0;border-radius:8px;color:#183f32;background:white;cursor:pointer}main{position:relative;margin:16px auto;max-width:100%;box-shadow:0 8px 40px #183f321a}main>svg{display:block;width:100%;height:auto}a:hover{opacity:.77}a:focus-visible,select:focus-visible,button:focus-visible{outline:3px solid #b46b11}aside{position:absolute;inset:0;background:#183f3266;display:grid;place-items:center}article{width:min(88%,380px);padding:28px;background:white;border-radius:20px}article button{background:#126548;color:white;margin:4px}progress{accent-color:#126548}small{display:block;text-align:center;margin:14px} @media(prefers-reduced-motion:no-preference){main>svg{animation:show .18s ease-out}@keyframes show{from{opacity:.55;transform:translateY(3px)}}}</style>
<header><b>Kitchen Mate · Design preview</b><select id="screen" aria-label="Screen"></select><select id="widths" aria-label="Viewport"></select><select id="mode" aria-label="State"></select></header><small>Sample data · No live account, camera, audio or purchases</small><main></main>
<script>
const pages=${JSON.stringify(pages)},sizes=${JSON.stringify(sizes)},feedback=${JSON.stringify(feedback)},errors=${JSON.stringify(errors)},targets=${JSON.stringify(targets)},files=${JSON.stringify(files)},links=${JSON.stringify(links)},logo=${JSON.stringify(logo)},forest='#183F32',ink='#202F29',sage='#E3EFE2',accent='#126548',muted='#50655A',white='#FFFFFF'
function asset(n){return files[n]}
${frame.toString()}
const pick=document.querySelector('#screen'), widths=document.querySelector('#widths'),mode=document.querySelector('#mode'),main=document.querySelector('main')
function fill(el,list){list.forEach((a,i)=>el.add(new Option(a,i)))}
fill(pick,pages.map(p=>p[0]));fill(widths,['Desktop · 1440','Tablet · 834','Mobile · 390']);fill(mode,['Default','Loading','Empty','Error','Success'])
widths.selectedIndex=innerWidth<600?2:innerWidth<1100?1:0
function render(){let i=pick.selectedIndex,w=sizes[widths.selectedIndex],s=mode.selectedIndex;main.style.width=w+'px';main.innerHTML=frame(i,w)
if(s){let [empty,cta,ok]=feedback[i];main.innerHTML+='<aside><article role="status"><b>'+pages[i][0]+'</b><h2>'+['','Loading…',empty,errors[i],ok][s]+'</h2>'+(s===1?'<progress></progress>':'')+'<p>'+(s===3?'Your changes haven’t been confirmed.':'')+'</p><button id="resume">'+['','Cancel',cta,'Retry','Done'][s]+'</button></article></aside>';main.querySelector('svg').setAttribute('inert','');document.querySelector('#resume').onclick=()=>jump(s===2?targets[i]:i);document.querySelector('#resume').focus()}}
function jump(i){pick.selectedIndex=i;mode.selectedIndex=0;render()}
main.onclick=e=>{const a=e.target.closest('a');if(!a)return;e.preventDefault();if(a.getAttribute('aria-label')==='Start voice preview'){mode.selectedIndex=4;render()}else jump(Number(a.getAttribute('href').slice(1)))}
pick.onchange=()=>jump(pick.selectedIndex);widths.onchange=mode.onchange=render;onkeydown=e=>{if(e.key==='Escape')jump(pick.selectedIndex)};jump(2)
</script></html>`
fs.writeFileSync('Prototype.html',html)
if(process.argv.includes('--check'))fs.writeFileSync('check.html',html.replace('</script>',`
let checks=0,bad=[]
for(let u=0;u<3;u++){
widths.selectedIndex=u
for(let p=0;p<16;p++){
jump(p)
for(const a of main.querySelectorAll('svg a'))if(!pages[+a.getAttribute('href').slice(1)])bad.push('link')
for(const el of main.querySelectorAll('text')){let q=el.getBoundingClientRect(),b=main.getBoundingClientRect();if(q.right>b.right+1||q.left<b.left-1)bad.push(p+' '+el.textContent)}
for(let s=0;s<5;s++){mode.selectedIndex=s;render();if(!main.querySelector('svg')||s&&!main.querySelector('button'))bad.push('state');checks++}
}}
widths.selectedIndex=0;jump(2)
for(const dest of [5,9,6,11,12,10,5]){main.querySelectorAll('a')[18].dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));if(pick.selectedIndex!==dest)bad.push('journey')}
document.title=checks+' cases '+JSON.stringify(bad)
</script>`))
fs.writeFileSync('States.md','# Screen and feedback matrix\n\nLoading shows the screen name with indeterminate progress and Cancel. Errors retain input and offer Retry. Success returns to the current view. All states are simulations.\n\n| Screen | Main action | Destination | Empty | Recovery | Error | Success |\n|---|---|---|---|---|---|---|\n'+pages.map(([n,,,a,j],i)=>[n,a,pages[j][0],feedback[i][0],feedback[i][1],errors[i],feedback[i][2]].join(' / ').replaceAll(' / ',' | ')).map(s=>'| '+s+' |').join('\n'))
