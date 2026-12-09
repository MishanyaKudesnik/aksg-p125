/* Разбор настоящего «Графика производства работ» заказчика.
   На вход — лист как массив строк (XLSX.utils.sheet_to_json(ws,{header:1})).

   Понимает два вида графика, которые реально приходят от ДКСС:
   1) недельный — месяц объявлен один раз и тянется вправо, под ним номера недель 1–5;
   2) декадный — месяц, под ним «I/II/III декада», и у каждой декады три колонки:
      объёмы, Чел., машины и механизмы.

   Кроме сроков вытаскивает то, чем заказчик живёт на самом деле: стоимость работы и её
   раскладку по периодам, выполнение на начало периода, остаток, иерархию
   «этап → глава сметы → раздел», состав работы по шагам, потребность в людях и технике
   и пометку «нужно технологическое окно». */
(function(root,factory){
  if(typeof module!=='undefined'&&module.exports)module.exports=factory();
  else root.AKSGImport=factory();
})(typeof self!=='undefined'?self:this,function(){
'use strict';

const MONTH={январ:1,феврал:2,март:3,апрел:4,май:5,мая:5,июн:6,июл:7,август:8,сентябр:9,
             октябр:10,ноябр:11,декабр:12};
const ROMAN={i:1,ii:2,iii:3};
const txt=v=>v==null?'':String(v).replace(/\s+/g,' ').trim();
const low=v=>txt(v).toLowerCase();
const pad=n=>String(n).padStart(2,'0');
const iso=(y,m,d)=>y+'-'+pad(m)+'-'+pad(d);
const lastDay=(y,m)=>new Date(Date.UTC(y,m,0)).getUTCDate();

/* «200/400» → факт 200, план 400; «1,2/2» → 1.2 и 2; просто «4» → факт 4 */
function cell(v){
  if(v==null||v==='')return null;
  if(typeof v==='number')return{fact:v,plan:null,raw:v};
  const s=txt(v).replace(',','.');
  const m=s.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)$/);
  if(m)return{fact:parseFloat(m[1]),plan:parseFloat(m[2]),raw:s};
  const one=s.match(/^-?\d+(?:\.\d+)?$/);
  if(one)return{fact:parseFloat(s),plan:null,raw:s};
  return{fact:null,plan:null,raw:s,text:true};
}
const num=v=>{
  if(v==null||v==='')return null;
  if(typeof v==='number')return v;
  const s=txt(v).replace(',','.').replace(/[^\d.-]/g,'');
  const n=parseFloat(s);return isFinite(n)?n:null;
};
/* «ПК 125+50» и диапазоны «ПК 10+00 – ПК 25+50» внутри названия работы */
function pickets(name){
  const out=[];const re=/ПК\s*(\d+)(?:\s*\+\s*(\d+))?/gi;let m;
  while((m=re.exec(name)))out.push(+m[1]+(m[2]?+m[2]/100:0));
  if(!out.length)return null;
  return{from:Math.min.apply(null,out),to:Math.max.apply(null,out)};
}

/* строки-итоги и агрегаты, которые в график попадать не должны */
const isTotal=s=>/^итого/i.test(s);
const isAggregate=s=>/^в\s*т\.?\s*ч\.?/i.test(s);
const isStage=s=>/^\d+\s*этап/i.test(s);
const isChapter=s=>/^глава\s*\d+/i.test(s);
const isPart=s=>/^раздел\s*\d+/i.test(s);
const isMoneyUnit=s=>/млн\.?\s*руб|тыс\.?\s*руб|^руб/i.test(s);
const isWindowLine=s=>/потребност[а-яё]*\s+в\s+технологическ/i.test(s);

function parseSchedule(rows,opts){
  opts=opts||{};
  const warn=[],R=rows||[];
  const width=R.reduce((m,r)=>Math.max(m,(r||[]).length),0);

  /* 1. строка заголовков */
  let head=-1;
  for(let i=0;i<Math.min(R.length,40);i++){
    const line=(R[i]||[]).map(low);
    if(line.some(v=>v.includes('наимен'))&&line.some(v=>/ед\.?\s*изм|объ[еёe]м|стоим/.test(v))){head=i;break}
  }
  if(head<0)return{ok:false,error:'Не нашёл строку заголовков — нужна колонка «Наименование работ»',warnings:warn};

  const H=(R[head]||[]).map(low);
  const find=re=>{for(let c=0;c<width;c++)if(H[c]&&re.test(H[c]))return c;return -1};
  const col={
    name:find(/наимен/),unit:find(/ед\.?\s*изм/),volume:find(/проектн.*об|^об[ьъ][еёe]м/),
    cost:find(/стоим/),factPrev:find(/выполнен[а-яё]*\s+(в|на)\s/),planYear:find(/план на \d{4}/),
    factNow:find(/выполнено по состоянию|выполнено на/),extra:find(/дополнительн/),
    contractor:find(/исполнител|подрядчик/),duration:find(/длительн|продолжительн/),
    rest:find(/остаток/),planPeriod:find(/запланированн[а-яё]* на период|план на период/)
  };
  if(col.name<0)return{ok:false,error:'Не нашёл колонку с наименованием работ',warnings:warn};
  const factDateMatch=H[col.factPrev]?.match(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/);
  const factDate=factDateMatch
    ?[factDateMatch[3],factDateMatch[2].padStart(2,'0'),factDateMatch[1].padStart(2,'0')].join('-')
    :null;
  /* «Проектный объем/стоимость млн.руб.» — одна колонка на две величины.
     Тогда деньги берём не отсюда, а из строки «млн.руб.» под работой. */
  const costShared=col.cost>=0&&col.cost===col.volume;
  if(costShared)col.cost=-1;

  /* 2. год графика */
  let year=null;
  for(let i=0;i<=head;i++)for(const v of (R[i]||[])){
    const m=txt(v).match(/20\d\d/);if(m)year=+m[0];
  }
  year=opts.year||year||new Date().getUTCFullYear();

  /* 3. сетка времени.
     Месяцы могут стоять в самой строке заголовков (недельный график) или ниже,
     под годом и кварталом (декадный). Ищем в пределах пяти строк. */
  const firstGridCol=Math.max(0,...['name','unit','volume','cost','factPrev','planYear',
    'factNow','extra','contractor','duration','rest','planPeriod'].map(k=>col[k]));
  const monthsIn=i=>{
    let n=0;for(let c=0;c<width;c++){const t=low((R[i]||[])[c]);
      if(t&&Object.keys(MONTH).some(k=>t.startsWith(k)))n++}
    return n;
  };
  let monthRow=-1,best=0;
  for(let i=head;i<Math.min(head+5,R.length);i++){const n=monthsIn(i);if(n>best){best=n;monthRow=i}}
  const monthOf=[];
  if(monthRow>=0){
    let cur=null;
    for(let c=0;c<width;c++){
      const t=low(R[monthRow][c]);
      const hit=Object.keys(MONTH).find(k=>t.startsWith(k));
      if(hit)cur=MONTH[hit];
      monthOf[c]=c>firstGridCol?cur:null;
    }
  }

  /* 3а. декадная сетка: «I декада» / «II декада» / «III декада» */
  let decadeRow=-1;
  for(let i=monthRow;i>=0&&i<Math.min(monthRow+4,R.length);i++){
    let hits=0;
    for(let c=0;c<width;c++)if(/^(i{1,3})\s*декад/i.test(low((R[i]||[])[c])))hits++;
    if(hits>=3){decadeRow=i;break}
  }
  /* 3б. недельная сетка: под месяцем номера недель 1–6 */
  let weekRow=-1;
  if(decadeRow<0)for(let i=head+1;i<Math.min(head+5,R.length);i++){
    let hits=0;
    for(let c=0;c<width;c++){
      const v=R[i]&&R[i][c];
      if(monthOf[c]&&typeof v==='number'&&v>=1&&v<=6)hits++;
    }
    if(hits>=4){weekRow=i;break}
  }

  const span={};              /* колонка объёмов → {from,to} */
  const res={};               /* колонка объёмов → {people,machines} */
  let weeks=0,decades=0;
  if(decadeRow>=0){
    /* строка с «Чел.» и «Машины и мех.» — обычно сразу под декадами (в файлах
       заказчика встречается опечатка «Машыны», поэтому ищем по «маш») */
    let resRow=-1;
    for(let i=decadeRow+1;i<Math.min(decadeRow+4,R.length);i++){
      let hits=0;
      for(let c=0;c<width;c++)if(/^чел/i.test(low((R[i]||[])[c])))hits++;
      if(hits>=3){resRow=i;break}
    }
    for(let c=0;c<width;c++){
      const m=monthOf[c],label=low(R[decadeRow][c]).match(/^(i{1,3})\s*декад/i);
      if(!m||!label)continue;
      const k=ROMAN[label[1].toLowerCase()];
      const d1=(k-1)*10+1,d2=k<3?k*10:lastDay(year,m);
      span[c]={from:iso(year,m,d1),to:iso(year,m,d2)};
      decades++;
      if(resRow>=0){
        const r={people:-1,machines:-1};
        for(let j=c;j<Math.min(c+3,width);j++){
          const t=low(R[resRow][j]);
          if(/^чел/.test(t))r.people=j;
          else if(/^маш|^машы/.test(t))r.machines=j;
        }
        if(r.people>=0||r.machines>=0)res[c]=r;
      }
    }
  }else if(weekRow>=0){
    for(let c=0;c<width;c++){
      const m=monthOf[c],w=R[weekRow][c];
      if(!m||typeof w!=='number')continue;
      const d1=1+(w-1)*7,d2=Math.min(d1+6,lastDay(year,m));
      if(d1>lastDay(year,m))continue;
      span[c]={from:iso(year,m,d1),to:iso(year,m,d2)};weeks++;
    }
  }
  if(!weeks&&!decades)warn.push('Сетка сроков не распознана — ни недель, ни декад. Сроки работ придётся проставить вручную');

  /* 4. хвост графика: сводные строки потребности в людях и технике, ЗОС и РНВ.
        Работами они не являются, поэтому основной разбор до них и останавливается. */
  let tail=R.length;
  for(let i=(decadeRow>=0?decadeRow:head)+1;i<R.length;i++){
    const line=(R[i]||[]).map(low);
    if(line.some(v=>/потребност[а-яё]*\s+в\s+людски/.test(v))||
       line.some(v=>/потребност[а-яё]*\s+в\s+технике/.test(v))||
       (txt((R[i]||[])[0]).toUpperCase()==='ЗОС')){tail=i;break}
  }

  /* 5. строки графика */
  const sections=[],works=[],byName={};
  let sec=null,stage='',chapter='',part='',group='',last=null,pendingAggregate=null;
  const addSection=name=>{
    const clean=name.replace(/^\s*(раздел|глава)\s*\d*\.?\s*/i,'').trim()||name;
    if(byName[clean.toLowerCase()])return (sec=byName[clean.toLowerCase()]);
    const id='S'+(sections.length+1);
    sec={id,name:clean,from:0,to:0};
    sections.push(sec);byName[clean.toLowerCase()]=sec;return sec;
  };
  const moneyOf=row=>({
    total:num(row[col.volume]),done:num(row[col.factPrev]),
    rest:col.rest>=0?num(row[col.rest]):null,
    plan:col.planPeriod>=0?num(row[col.planPeriod]):null
  });
  const totals={};
  let totalPeriods=[];

  const start=(decadeRow>=0?decadeRow:(weekRow>=0?weekRow:head))+(decadeRow>=0?2:1);
  for(let i=start;i<tail;i++){
    const row=R[i]||[];
    const a=txt(row[0]),b=txt(row[col.name]);
    const unit=txt(row[col.unit]);
    const numbered=/^\d+$/.test(a);
    const name=numbered?b:(b||a);
    if(!name&&!(isMoneyUnit(unit)&&last))continue;

    /* 5а. строка денег: «млн.руб.» в колонке единиц.
           Если прямо перед ней шла строка «в т.ч. ...», деньги принадлежат ей, а не работе —
           иначе пустая строка поставки оборудования затирает стоимость самой работы. */
    if(!a&&!b&&isMoneyUnit(unit)){
      const m=moneyOf(row);
      if(pendingAggregate&&last){
        if(/оборудован/i.test(pendingAggregate))last.equipmentCost=m.total;
      }else if(last){
        last.cost=m.total;last.costDone=m.done;last.costRest=m.rest;last.costPlan=m.plan;
        last.costByPeriod=periodCells(row,span,null);
      }
      pendingAggregate=null;
      continue;
    }
    pendingAggregate=null;

    /* 5б. заголовки структуры в первой колонке */
    if(!numbered&&a){
      if(isTotal(a)){const m=moneyOf(row);
        if(m.total!=null){
          totals.contract=m.total;totals.done=m.done;totals.rest=m.rest;totals.plan=m.plan;
          totalPeriods=periodCells(row,span,null);
        }
        last=null;continue}
      if(/^непредвиденн/i.test(a)){const m=moneyOf(row);if(m.total!=null)totals.contingency=m.total;last=null;continue}
      if(isAggregate(a)){last=null;continue}
      if(isStage(a)){stage=a;chapter='';part='';last=null;continue}
      if(isChapter(a)){chapter=a;part='';addSection(a);
        const m=moneyOf(row);if(m.total!=null)sec.cost=m.total;
        last=null;continue}
      if(isPart(a)){part=a;addSection(a);last=null;continue}
      if(!unit&&!b){ /* прочий заголовок без единиц: «Разработка рабочей документации», «Прочие» */
        chapter=a;part='';addSection(a);last=null;continue}
    }

    /* 5в. подзаголовок: есть только стоимость, ни объёма, ни единиц.
           Такой строкой в недельном графике разбивают работы на смысловые группы. */
    if(!unit&&num(row[col.volume])==null&&col.cost>=0&&num(row[col.cost])!=null){group=name;continue}

    /* 5г. строка без номера, но с названием — шаг внутри последней работы */
    if(!numbered&&b&&last){
      if(isWindowLine(b)){
        /* в бланке эта строка стоит под каждой работой и чаще всего пустая —
           настоящая потребность в «окне» та, где проставлены числа */
        const cells=periodCells(row,span,null);
        if(cells.length||num(row[col.volume])!=null)last.needsWindow=true;
        continue;
      }
      if(isAggregate(b)){pendingAggregate=b;continue}
      last.steps.push({name:b,unit,
        volume:num(row[col.volume]),duration:col.duration>=0?txt(row[col.duration]):'',
        periods:periodCells(row,span,res)});
      continue;
    }
    if(!numbered&&!sec)continue;        /* до первого раздела ничего осмысленного нет */
    if(!b)continue;

    if(!sec)addSection('Объект');
    const volume=num(row[col.volume]);
    const factNow=num(row[col.factNow]),factPrev=num(row[col.factPrev]);
    const fact=factNow!=null?factNow:factPrev;

    const periods=periodCells(row,span,res);
    let from=null,to=null;
    for(const p of periods){
      if(p.volume==null&&p.people==null&&p.machines==null)continue;
      if(!from||p.from<from)from=p.from;
      if(!to||p.to>to)to=p.to;
    }
    let progress=0;
    if(volume&&volume>0&&fact!=null){
      progress=Math.round(fact/volume*100);
      if(progress>100){warn.push(`«${name}»: выполнено ${fact} при проектном объёме ${volume} — засчитано как 100 %`);progress=100}
      if(progress<0)progress=0;
    }
    const pk=pickets(name);
    const note=[group,chapter&&chapter!==sec.name?chapter:'',
                unit&&volume!=null?`${volume} ${unit}`:'',fact!=null?`факт ${fact}`:'',
                txt(row[col.extra])&&`доп. объём: ${txt(row[col.extra])}`].filter(Boolean).join(' · ');
    if(!from)warn.push(`«${name}»: в графике нет ${decades?'декад':'недель'} — срок не определён`);
    last={
      id:'W'+(works.length+1),name,section:sec.id,
      pkFrom:pk?pk.from:0,pkTo:pk?pk.to:0,
      planStart:from||'',planEnd:to||'',
      progress,status:progress>=100?'done':progress>0?'work':'plan',
      source:'excel',dep:'',note:note.slice(0,300),
      unit,volume,fact,cost:col.cost>=0?num(row[col.cost]):null,
      stage,chapter,part,
      contractor:col.contractor>=0?txt(row[col.contractor]):'',
      duration:col.duration>=0?txt(row[col.duration]):'',
      rest:col.rest>=0?num(row[col.rest]):null,
      planPeriod:col.planPeriod>=0?num(row[col.planPeriod]):null,
      periods,steps:[],needsWindow:false,
      peoplePeak:Math.max(0,...periods.map(p=>p.people||0)),
      machinesPeak:Math.max(0,...periods.map(p=>p.machines||0))
    };
    works.push(last);
  }

  /* 6. хвост: сводная потребность в людях и технике по периодам */
  const demand={people:[],machines:[],byKind:[]};
  for(let i=tail;i<R.length;i++){
    const row=R[i]||[];
    const label=row.map(low).find(v=>v&&/потребност|^зос$|^рнв$/.test(v))||'';
    const cells=periodCells(row,span,null);
    const vals=cells.filter(c=>c.volume!=null);
    if(/людски/.test(label))demand.people=vals.map(c=>({from:c.from,to:c.to,n:c.volume}));
    else if(/технике/.test(label))demand.machines=vals.map(c=>({from:c.from,to:c.to,n:c.volume}));
    else if(!label&&vals.length){
      const kind=row.map(txt).find(v=>v&&!/^[\d.,]+$/.test(v));
      if(kind&&!/^в т\.?ч/i.test(kind))demand.byKind.push({kind,periods:vals.map(c=>({from:c.from,to:c.to,n:c.volume}))});
    }
  }

  /* пикеты участка — по его работам */
  for(const s of sections){
    const ws=works.filter(w=>w.section===s.id);
    s.from=ws.length?Math.min.apply(null,ws.map(w=>w.pkFrom)):0;
    s.to=ws.length?Math.max.apply(null,ws.map(w=>w.pkTo)):0;
  }
  const dated=works.filter(w=>w.planStart&&w.planEnd);
  const money=works.reduce((s,w)=>s+(w.cost||0),0);
  return{ok:true,year,sections:sections.filter(s=>works.some(w=>w.section===s.id)),works,
    warnings:warn,totals,totalPeriods,demand,
    meta:{headerRow:head+1,weekRow:weekRow>=0?weekRow+1:null,decadeRow:decadeRow>=0?decadeRow+1:null,
      grid:decades?'декады':weeks?'недели':'нет',weeks,decades,factDate,
      period:dated.length?{from:dated.map(w=>w.planStart).sort()[0],
                           to:dated.map(w=>w.planEnd).sort().slice(-1)[0]}:null,
      dated:dated.length,money:Math.round(money*1000)/1000,
      stages:[...new Set(works.map(w=>w.stage).filter(Boolean))],
      chapters:[...new Set(works.map(w=>w.chapter).filter(Boolean))],
      steps:works.reduce((s,w)=>s+w.steps.length,0),
      windows:works.filter(w=>w.needsWindow).length,
      columns:col}};
}

/* значения строки по колонкам сетки: объём и, если есть, люди и техника */
function periodCells(row,span,res){
  const out=[];
  for(const c in span){
    const v=cell(row[c]);
    const r=res&&res[c];
    const people=r&&r.people>=0?num(row[r.people]):null;
    const machines=r&&r.machines>=0?num(row[r.machines]):null;
    if((!v||(v.fact==null&&v.plan==null))&&people==null&&machines==null)continue;
    out.push({from:span[c].from,to:span[c].to,
      volume:v?(v.fact!=null?v.fact:v.plan):null,
      plan:v?v.plan:null,people,machines});
  }
  return out.sort((a,b)=>a.from<b.from?-1:1);
}

return{parseSchedule,cell,num,pickets,periodCells,MONTH};
});
