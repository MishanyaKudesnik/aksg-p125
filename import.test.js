/* Импорт двух форматов графика на учебных XLSX из docs/demo. */
const {test}=require('node:test');
const assert=require('node:assert');
const fs=require('node:fs'),path=require('node:path');
const XLSX=require('./public/xlsx.full.min.js');
const P=require('./public/import-schedule.js');

function readDemo(filename){
  const buf=fs.readFileSync(path.join(__dirname,'docs','demo',filename));
  const book=XLSX.read(buf,{type:'buffer'});
  return P.parseSchedule(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],
    {header:1,raw:true,blankrows:true}));
}
const weekly=readDemo('grafik-nedeli.xlsx');

test('клетка «факт/план» и запятая как разделитель',()=>{
  assert.deepEqual(P.cell('200/400'),{fact:200,plan:400,raw:'200/400'});
  assert.deepEqual(P.cell('1,2/2'),{fact:1.2,plan:2,raw:'1.2/2'});
  assert.equal(P.cell(4).fact,4);
  assert.equal(P.cell('0,6').fact,0.6);
  assert.equal(P.cell(''),null);
});

test('пикетаж вытаскивается из названия работы',()=>{
  assert.deepEqual(P.pickets('Монтаж трубопровода ПК 125+50'),{from:125.5,to:125.5});
  assert.deepEqual(P.pickets('Путь от ПК 10+00 до ПК 25+50'),{from:10,to:25.5});
  assert.equal(P.pickets('Балластировка пути'),null);
});

test('недельная книга: шапка, разделы, сроки и проценты выполнения',()=>{
  assert.equal(weekly.ok,true);
  assert.equal(weekly.year,2026);
  assert.equal(weekly.meta.headerRow,3);
  assert.equal(weekly.meta.grid,'недели');
  assert.equal(weekly.meta.weeks,8);
  assert.equal(weekly.sections.length,2);
  assert.equal(weekly.works.length,4);
  assert.ok(weekly.works.every(w=>weekly.sections.some(section=>w.section===section.id)));
  const ballast=weekly.works[1];
  assert.match(ballast.name,/^Отсыпка балласта/);
  assert.equal(ballast.planStart,'2026-11-15');
  assert.equal(ballast.planEnd,'2026-11-28');
  assert.equal(ballast.progress,40);
  assert.equal(ballast.status,'work');
  assert.equal(ballast.pkTo,12);
  assert.match(ballast.note,/200 м³.*факт 80/);
  assert.equal(weekly.works[0].status,'done');
});

test('недельная книга: пустой срок виден в предупреждении и остаётся пустым',()=>{
  assert.equal(weekly.meta.dated,3);
  assert.equal(weekly.works[3].planStart,'');
  assert.equal(weekly.works[3].planEnd,'');
  assert.equal(weekly.warnings.length,1);
  assert.match(weekly.warnings[0],/Проверка автоматики.*срок не определён/);
});

test('пустой и посторонний лист не притворяются графиком',()=>{
  assert.equal(P.parseSchedule([]).ok,false);
  assert.equal(P.parseSchedule([['привет','мир'],[1,2]]).ok,false);
  assert.match(P.parseSchedule([['что-то']]).error,/Наименование/);
});

/* ---------- пикетаж в привычной записи «ПК 125+50» ---------- */
const E=require('./public/engine.js');

test('пикет показывается так, как его пишут путейцы', ()=>{
  assert.equal(E.pkLabel(125.5),'ПК 125+50');
  assert.equal(E.pkFmt(0),'0+00');
  assert.equal(E.pkFmt(120),'120+00');
  assert.equal(E.pkFmt(7.07),'7+07');          /* метры всегда двумя знаками */
  assert.equal(E.pkRange(10,25.5),'ПК 10+00 – ПК 25+50');
  assert.equal(E.pkRange(120,120),'ПК 120+00'); /* точка, а не пустой диапазон */
});

test('пикет принимается и записью, и числом', ()=>{
  assert.equal(E.pkParse('125+50'),125.5);
  assert.equal(E.pkParse('ПК 125 + 50'),125.5);
  assert.equal(E.pkParse('125,5'),125.5);
  assert.equal(E.pkParse('260'),260);
  assert.equal(E.pkParse(42),42);
  assert.equal(E.pkParse(''),0);
  assert.equal(E.pkParse('ерунда'),0);
});

test('запись и разбор не теряют значение по кругу', ()=>{
  for(const v of [0,1,7.07,99.99,125.5,260,1000.25])
    assert.equal(E.pkParse(E.pkFmt(v)),Math.round(v*100)/100,'ПК '+v);
});

test('работа хранит пикет числом, откуда бы он ни пришёл', ()=>{
  const w=E.newWork('W9','Проба','S1','ПК 125+50','130+00','2026-01-01','2026-02-01',0,'plan');
  assert.equal(w.pkFrom,125.5);
  assert.equal(w.pkTo,130);
});

test('в выгрузке Excel пикет читается обратно', ()=>{
  const st={sections:[],works:[]};
  E.importRows([{'Работа':'Срезка','Участок':'У1','ПК от':'ПК 125+50','ПК до':'ПК 130+00',
    'План с':'01.03.2027','План по':'10.03.2027','Факт %':0}],st);
  assert.equal(st.works[0].pkFrom,125.5);
  assert.equal(st.works[0].pkTo,130);
});

/* ---------- кривые освоения: план, факт, прогноз ---------- */
const mk=(id,a,b,p,dep)=>{const w=E.newWork(id,'Работа '+id,'S1',0,10,a,b,p,p>=100?'done':p?'work':'plan','manual',dep||'');return w};

test('план идёт от нуля до ста между плановыми датами', ()=>{
  const w=mk('W1','2026-01-01','2026-03-01',0);
  assert.equal(E.expectedAt(w,E.ts('2025-12-01')),0,'до начала — ноль');
  assert.equal(Math.round(E.expectedAt(w,E.ts('2026-02-01'))),53);
  assert.equal(E.expectedAt(w,E.ts('2026-04-01')),100,'после срока — сто');
});

test('кривая освоения: три линии, стыкуются в точке «сегодня»', ()=>{
  const w=mk('W1','2026-01-01','2026-03-01',50);
  w.updatedAt='2026-02-01T00:00:00Z';
  const now=E.ts('2026-02-01');
  const c=E.curves({works:[w]},{now,points:20,
    history:[{work:'W1',progress:20,at:'2026-01-15 10:00'}]});
  assert.equal(c.factNow,50,'факт на сегодня — текущий процент');
  assert.equal(c.fact[0].v,0,'до первой записи факт нулевой');
  assert.ok(c.fact.some(x=>x.v===20),'промежуточная запись видна на линии');
  assert.equal(c.fact[c.fact.length-1].t,now,'факт заканчивается сегодня');
  assert.equal(c.forecast[0].t,now,'прогноз начинается сегодня');
  assert.equal(c.forecast[0].v,c.factNow,'линии стыкуются');
  assert.equal(c.forecast[c.forecast.length-1].v,100,'прогноз доходит до ста');
  assert.ok(c.plan.every((x,i,a)=>!i||x.v>=a[i-1].v),'план не убывает');
});

test('без хронологии факт опирается на дату изменения записи', ()=>{
  const w=mk('W1','2026-01-01','2026-03-01',40);
  w.updatedAt='2026-02-10T00:00:00Z';
  const c=E.curves({works:[w]},{now:E.ts('2026-02-20'),points:30,history:[]});
  assert.equal(c.factNow,40);
  assert.equal(c.fact[0].v,0,'раньше изменения ничего не придумываем');
});

test('отставание видно по расхождению плана и факта', ()=>{
  const a=mk('W1','2026-01-01','2026-03-01',10),b=mk('W2','2026-01-01','2026-03-01',10);
  a.updatedAt=b.updatedAt='2026-02-01T00:00:00Z';
  const c=E.curves({works:[a,b]},{now:E.ts('2026-02-01'),points:12,history:[]});
  assert.ok(c.planNow>c.factNow,'план выше факта');
  assert.ok(c.endForecast>c.endPlan,'прогнозная дата позже плановой');
});

test('работы без дат в кривую не попадают и её не ломают', ()=>{
  const good=mk('W1','2026-01-01','2026-03-01',50);
  const bad=E.newWork('W2','Без дат','S1',0,10,'','',0,'plan');
  const c=E.curves({works:[good,bad]},{now:E.ts('2026-02-01'),points:10,history:[]});
  assert.ok(c.plan.length,'кривая построена');
  assert.ok(c.plan.every(x=>isFinite(x.v)),'нет NaN');
});

test('пустой график не роняет расчёт', ()=>{
  const c=E.curves({works:[]},{now:E.ts('2026-02-01')});
  assert.deepEqual(c.plan,[]);
  assert.equal(c.factNow,0);
});

test('без хронологии ход работы восстанавливается по её плану, но не выше факта', ()=>{
  const w=mk('W1','2026-09-01','2026-10-15',100);
  w.updatedAt='2026-11-20T00:00:00Z';
  const c=E.curves({works:[w]},{now:E.ts('2026-11-26'),points:10,history:[]});
  assert.equal(c.fact[0].v,0,'в начале ноль');
  assert.equal(c.factNow,100,'в конце — достигнутый процент');
  assert.ok(c.fact.some(x=>x.v>0&&x.v<100),'между ними есть ход, а не обрыв');
  assert.ok(c.fact.every(x=>x.v<=100),'выше факта линия не идёт');
  assert.equal(c.guessed,1,'в подписи честно сказано, что работа восстановлена');
});

test('восстановленная линия не превышает достигнутый процент', ()=>{
  const w=mk('W1','2026-01-01','2026-06-01',40);
  w.updatedAt='2026-05-01T00:00:00Z';
  const c=E.curves({works:[w]},{now:E.ts('2026-05-01'),points:20,history:[]});
  assert.ok(c.fact.every(x=>x.v<=40),'потолок — 40 %');
  assert.equal(c.factNow,40);
});

test('если хронология есть, ничего не восстанавливается', ()=>{
  const w=mk('W1','2026-01-01','2026-06-01',40);
  w.updatedAt='2026-05-01T00:00:00Z';
  const c=E.curves({works:[w]},{now:E.ts('2026-05-01'),points:20,
    history:[{work:'W1',progress:40,at:'2026-04-20 09:00'}]});
  assert.equal(c.guessed,0);
  assert.equal(c.fact[0].v,0,'до записи — ноль, план не подставляется');
});

/* ---------- виды работ: слои стройки ---------- */
test('работы раскладываются по слоям стройки по названию', ()=>{
  const k=n=>E.workKind({name:n});
  assert.equal(k('Земляное полотно'),'zem');
  assert.equal(k('Срезка растительного слоя'),'zem');
  assert.equal(k('Разработка грунта экскаватором'),'zem');
  assert.equal(k('Отсыпка щебёночного балласта'),'vsp');
  assert.equal(k('Укладка рельсошпальной решётки'),'vsp');
  assert.equal(k('Устройство СЦБ'),'scb');
  assert.equal(k('Прокладка кабеля связи'),'scb');
  assert.equal(k('Электрификация'),'el');
  assert.equal(k('Монтаж опор контактной сети'),'el');
  assert.equal(k('Монтаж трубопровода ПК 17+20'),'isso');
  assert.equal(k('Устройство водопропускной трубы'),'isso');
  assert.equal(k('Непонятная работа'),'etc','что не узнали — в «прочие», а не выброшено');
});

test('у каждого слоя есть человеческое название', ()=>{
  for(const k of E.KINDS){
    assert.ok(k.id&&k.name&&k.hint,'слой описан: '+k.id);
    assert.equal(E.kindName(k.id),k.name);
  }
  assert.equal(E.KINDS[E.KINDS.length-1].id,'etc','«прочие» идут последними');
});

/* ---------- разбор ведомости профиля ---------- */
test('ведомость профиля читается с русскими заголовками', ()=>{
  const r=E.profileRows([
    {'Пикет':'ПК 0+00','Отметка земли':142.3,'Проектная отметка':144.1},
    {'Пикет':'ПК 1+50','Отметка земли':'141,05','Проектная отметка':'143,60'},
    {'Пикет':'','Отметка земли':5},
    {'Пикет':'ПК 2+00'},
  ]);
  assert.equal(r.length,2,'строки без пикета или без отметок пропущены');
  assert.equal(r[1].pk,1.5);
  assert.equal(r[1].ground,141.05,'запятая как разделитель понимается');
});

test('точки профиля не дублируются и идут по возрастанию пикета', ()=>{
  const r=E.profileRows([{pk:20,ground:1,design:2},{pk:0,ground:3,design:4},{pk:20,ground:9,design:9}]);
  assert.deepEqual(r.map(x=>x.pk),[0,20]);
});

test('рабочая отметка: плюс насыпь, минус выемка', ()=>{
  assert.equal(E.working({ground:142.3,design:144.1}),1.8);
  assert.equal(E.working({ground:145.4,design:146.2}),0.8);
  assert.equal(E.working({ground:146.8,design:144.0}),-2.8);
  assert.equal(E.working({ground:null,design:144}),null,'без одной отметки не считаем');
});

test('уклон считается в тысячных по проектной линии', ()=>{
  /* 1 метр подъёма на 1000 м пути — это ровно 1 ‰ */
  assert.equal(E.slope({pk:0,design:100},{pk:10,design:101}),1);
  assert.equal(E.slope({pk:0,design:100},{pk:10,design:99}),-1);
  assert.equal(E.slope({pk:0,design:100},{pk:0,design:101}),null,'нулевая длина — не уклон');
});

test('сводка профиля: диапазон, насыпи, выемки, крутейший уклон', ()=>{
  const r=E.profileRows([{pk:0,ground:100,design:102},{pk:10,ground:105,design:103},
    {pk:20,ground:106,design:101}]);
  const s=E.profileSummary(r);
  assert.equal(s.points,3);
  assert.equal(s.from,0);assert.equal(s.to,20);
  assert.equal(s.min,100);assert.equal(s.max,106);
  assert.equal(s.fill,1,'одна насыпь');
  assert.equal(s.cut,2,'две выемки');
  assert.equal(s.steep.i,-2,'самый крутой участок — две тысячных вниз');
});

test('пустая ведомость не ломает сводку', ()=>{
  assert.equal(E.profileSummary([]).points,0);
  assert.equal(E.profileRows(null).length,0);
});

/* Декадный шаблон: по три периода в месяце, денежные подстроки и ресурсы. */
const decade=readDemo('grafik-dekady.xlsx');

test('декадная книга: сроки, этапы, главы и шаги',()=>{
  assert.equal(decade.ok,true);
  assert.equal(decade.meta.grid,'декады');
  assert.equal(decade.meta.decades,6);
  assert.equal(decade.meta.weeks,0);
  assert.equal(decade.meta.factDate,'2026-10-31');
  assert.equal(decade.meta.dated,3);
  assert.equal(decade.sections.length,3);
  assert.equal(decade.works.length,4);
  assert.ok(decade.works.every(w=>decade.sections.some(section=>w.section===section.id)));
  assert.equal(decade.meta.stages.length,2);
  assert.equal(decade.meta.chapters.length,2);
  const [earth,ballast,cable,check]=decade.works;
  assert.equal(earth.stage,'1 этап строительства');
  assert.equal(earth.chapter,'Глава 1. Подготовка пути');
  assert.equal(earth.contractor,'Бригада А');
  assert.equal(earth.duration,'20 дн.');
  assert.equal(earth.progress,50);
  assert.equal(earth.steps[0].name,'Подготовка основания');
  assert.equal(earth.needsWindow,false);
  assert.equal(ballast.planStart,'2026-11-21');
  assert.equal(ballast.planEnd,'2026-12-10');
  assert.equal(cable.planEnd,'2026-12-31');
  assert.equal(check.planStart,'');
  assert.match(decade.warnings[0],/Проверка автоматики.*срок не определён/);
});

test('декадная книга: суммы по работам, договору и периодам',()=>{
  assert.deepEqual(decade.totals,{contract:5,done:1.6,rest:3.4,plan:3.4});
  const [earth]=decade.works;
  assert.equal(earth.cost,2.4);
  assert.equal(earth.costDone,1.2);
  assert.equal(earth.equipmentCost,null);
  assert.deepEqual(earth.costByPeriod.map(p=>p.volume),[0.6,0.6]);
  const source=E.scheduleSourceFromImport(decade,'grafik-dekady.xlsx');
  assert.equal(source.planFromTotal,true);
  assert.deepEqual(source.plan.map(p=>p.n),[0.6,0.6,0.8,0.8,0.4,0.2]);
  assert.equal(source.totals.contract,5);
});

test('декадная книга: ресурсы для работ и сводки',()=>{
  assert.deepEqual(decade.works[0].periods[0],{
    from:'2026-11-01',to:'2026-11-10',volume:60,plan:null,people:4,machines:2
  });
  assert.equal(decade.works[1].peoplePeak,6);
  assert.equal(decade.works[1].machinesPeak,2);
  assert.deepEqual(decade.demand.people.map(p=>p.n),[4,5,6,6,3,2]);
  assert.deepEqual(decade.demand.machines.map(p=>p.n),[2,2,2,2,1,1]);
  assert.equal(decade.demand.byKind[0].kind,'Экскаватор');
});

test('деньги показываются одинаково во всём интерфейсе',()=>{
  const nb=' ';
  assert.equal(E.money(123.456),'123,46'+nb+'млн'+nb+'₽','в миллионах всегда два знака — суммы в столбце выравниваются');
  assert.equal(E.money(4.687),'4,69'+nb+'млн'+nb+'₽','единицы миллионов — два знака');
  assert.equal(E.money(0.6321),'632'+nb+'100'+nb+'₽','меньше миллиона — в рублях, разряды неразрывны');
  assert.equal(E.money(0),'0'+nb+'₽');
  assert.equal(E.money(-30.759141),'−'+'30,76'+nb+'млн'+nb+'₽','минус настоящий, а не дефис');
  assert.equal(E.money(null),'—');
  assert.equal(E.money('нет'),'—','мусор не превращается в ноль рублей');
  assert.equal(E.money('12,5'),'12,50'+nb+'млн'+nb+'₽','запятая как разделитель читается');
});

test('поля графика заказчика переживают нормализацию, а лишнее отсекается',()=>{
  const st={sections:[{id:'S1',name:'Участок',from:0,to:10}],evidence:[],
    works:[{id:'W1',name:'Работа',section:'S1',progress:10,
      unit:'м3',volume:'2570',fact:600,cost:4.687,costRest:3.5,
      stage:'1 Этап',chapter:'Глава 2',contractor:'ООО',duration:'21 дн.',needsWindow:true,
      periods:[{from:'2025-04-01',to:'2025-04-10',volume:570,people:6,machines:2},{to:'без начала'}],
      steps:[{name:'Фундамент',unit:'м3',volume:73.91},{name:''}],
      мусор:'не должен доехать'}]};
  const w=E.normalize(st).works[0];
  assert.equal(w.unit,'м3');
  assert.equal(w.volume,2570,'строка с числом приводится к числу');
  assert.ok(Math.abs(w.cost-4.687)<1e-9);
  assert.equal(w.chapter,'Глава 2');
  assert.equal(w.needsWindow,true);
  assert.equal(w.periods.length,1,'период без даты начала отброшен');
  assert.equal(w.periods[0].people,6);
  assert.equal(w.steps.length,1,'шаг без названия отброшен');
  assert.equal(w.мусор,undefined,'посторонние поля в состояние не попадают');
});

test('работа, заведённая руками, новых полей не получает',()=>{
  const st={sections:[{id:'S1',name:'У',from:0,to:1}],evidence:[],
    works:[{id:'W1',name:'Руками',section:'S1',progress:0}]};
  const w=E.normalize(st).works[0];
  for(const k of ['unit','volume','cost','periods','steps','stage','chapter','needsWindow'])
    assert.equal(w[k],undefined,'поле '+k+' не выдумывается');
});

test('итог по группе считается в деньгах, а не средним по работам',()=>{
  /* дешёвая работа закрыта, дорогая не начата: простое среднее дало бы 50 % готовности */
  const t=E.totalsOf([{progress:100,cost:1},{progress:0,cost:9}]);
  assert.equal(t.progress,10,'готовность по освоенным деньгам');
  assert.equal(t.count,2);
  assert.equal(t.done,1);
  assert.equal(t.cost,10);
  assert.equal(t.costRest,9);
});

test('без стоимости итог остаётся средним по работам',()=>{
  const t=E.totalsOf([{progress:100},{progress:0}]);
  assert.equal(t.progress,50);
  assert.equal(t.cost,null,'пустая колонка денег, а не ноль рублей');
});

test('освоенное берётся из графика, если оно там есть',()=>{
  const t=E.totalsOf([{progress:50,cost:10,costDone:7}]);
  assert.equal(t.costDone,7,'цифра заказчика важнее пересчёта по проценту');
  assert.equal(t.progress,70);
});

test('график группируется по смете, а без сметы — по участкам',()=>{
  const ws=[{id:'W1',stage:'1 Этап',chapter:'Глава 1',progress:100,cost:1},
            {id:'W2',stage:'1 Этап',chapter:'Глава 2',progress:0,cost:9,peoplePeak:6},
            {id:'W3',stage:'2 Этап',chapter:'Глава 2',progress:50,cost:2}];
  const g=E.grouped(ws,[]);
  assert.equal(g.levels,2,'этап и глава — два уровня');
  assert.equal(g.groups.length,2);
  assert.equal(g.groups[0].title,'1 Этап');
  assert.equal(g.groups[0].children.length,2,'внутри этапа две главы');
  assert.equal(g.groups[0].totals.progress,10);
  assert.equal(g.groups[0].totals.people,6,'пик людей по группе');

  const plain=E.grouped([{id:'A',section:'S1',progress:40},{id:'B',section:'S1',progress:60}],
    [{id:'S1',name:'Участок 1'}]);
  assert.equal(plain.levels,1,'без сметы остаётся привычная группировка по участку');
  assert.equal(plain.groups[0].children[0].title,'Участок 1');
  assert.equal(plain.groups[0].totals.progress,50);
});

test('пустой график не ломает группировку',()=>{
  const g=E.grouped([],[]);
  assert.equal(g.groups.length,0);
  assert.equal(E.totalsOf([]).progress,0);
});

/* ===== Деньги месяца: приёмка у заказчика месячная, и отставание измеряется рублями ===== */
const apr=Date.UTC(2025,3,15);
const workApr=()=>({id:'W1',cost:10,progress:50,planStart:'2025-04-01',planEnd:'2025-04-30',
  periods:[{from:'2025-04-01',to:'2025-04-10',volume:300},{from:'2025-04-11',to:'2025-04-20',volume:700}],
  history:[{d:'2025-03-20',p:20},{d:'2025-04-12',p:50}]});

test('деньги работы раскладываются по декадам, а не ровным слоем по дням',()=>{
  const w=workApr();
  assert.equal(E.costOn(w,Date.UTC(2025,3,1),Date.UTC(2025,3,30)),10,'весь апрель — вся стоимость');
  assert.equal(E.costOn(w,Date.UTC(2025,3,1),Date.UTC(2025,3,10)),3,'в первой декаде 30 % объёма');
  assert.equal(E.costOn(w,Date.UTC(2025,3,11),Date.UTC(2025,3,20)),7,'во второй — 70 %');
  assert.equal(E.costOn(w,Date.UTC(2025,4,1),Date.UTC(2025,4,31)),0,'в мае работы нет');
});

test('без декад деньги раскладываются ровно по дням планового срока',()=>{
  const w={id:'W',cost:30,planStart:'2025-04-01',planEnd:'2025-04-30'};
  assert.equal(Math.round(E.costOn(w,Date.UTC(2025,3,1),Date.UTC(2025,3,10))),10,'треть месяца — треть денег');
});

test('за месяц засчитывается только прирост процента, а не всё выполнение',()=>{
  const m=E.monthMoney([workApr()],{now:apr,evidence:[]});
  assert.equal(m.plan,10,'по графику в апреле 10 млн');
  assert.equal(m.fact,3,'процент вырос с 20 до 50 — это 3 млн, а не 5');
  assert.equal(m.gap,-7,'недовыполнение месяца в рублях — повод для претензии');
  assert.equal(m.contract,10);
  assert.equal(m.done,5,'освоено всего по договору');
  assert.equal(m.rest,5);
});

test('в КС-2 уходит только подтверждённое',()=>{
  const w=workApr();
  const no=E.monthMoney([w],{now:apr,evidence:[]});
  assert.equal(no.noProof,1);
  assert.equal(no.noProofCost,3,'без акта или фото эти деньги в КС-2 не попадут');
  assert.equal(no.readyCost,0);
  const yes=E.monthMoney([w],{now:apr,evidence:[{id:'E1',work:'W1',type:'Акт'}]});
  assert.equal(yes.readyCost,3);
  assert.equal(yes.noProofCost,0);
});

test('работы без стоимости в денежный расчёт не лезут',()=>{
  const m=E.monthMoney([{id:'A',progress:50,planStart:'2025-04-01',planEnd:'2025-04-30'}],{now:apr});
  assert.equal(m.works,0);
  assert.equal(m.contract,0);
  assert.equal(m.plan,0);
});

test('исходное освоение и записи после отчётной даты не выдаются за факт месяца',()=>{
  const w={...workApr(),costDone:2,costByPeriod:[{from:'2025-04-01',to:'2025-04-10',volume:1.75}],
    history:[{d:'2025-04-03',p:20},{d:'2025-04-26',p:50}]};
  const earlier=E.monthMoney([w],{now:apr});
  assert.equal(earlier.plan,1.75);
  assert.equal(earlier.factObserved,false);
  const later=E.monthMoney([w],{now:Date.UTC(2025,3,28),evidence:[{work:w.id,date:'2025-03-30'}]});
  assert.equal(later.fact,3);
  assert.equal(later.readyCost,0);
});

test('потребность в людях и технике берётся из декад ближайших дней',()=>{
  const w={id:'W1',periods:[{from:'2025-04-01',to:'2025-04-10',people:6,machines:2},
                            {from:'2025-04-21',to:'2025-04-30',people:25,machines:16}]};
  const near=E.resourceNeed([w],{now:Date.UTC(2025,3,5),days:7});
  assert.equal(near.people,6,'на этой неделе нужно шесть человек');
  assert.equal(near.machines,2);
  const later=E.resourceNeed([w],{now:Date.UTC(2025,3,25),days:7});
  assert.equal(later.people,25,'в третьей декаде пик');
  assert.equal(E.resourceNeed([w],{now:Date.UTC(2025,5,1),days:7}).people,0,'в июне работ нет');
});

test('технологические окна показываются только по незакрытым работам ближайших дней',()=>{
  const ws=[{id:'A',needsWindow:true,progress:0,planStart:'2025-04-01',planEnd:'2025-04-10'},
            {id:'B',needsWindow:true,progress:100,planStart:'2025-04-01',planEnd:'2025-04-10'},
            {id:'C',needsWindow:false,progress:0,planStart:'2025-04-01',planEnd:'2025-04-10'},
            {id:'D',needsWindow:true,progress:0,planStart:'2025-09-01',planEnd:'2025-09-10'}];
  const soon=E.windowsSoon(ws,{now:Date.UTC(2025,3,3),days:7});
  assert.deepEqual(soon.map(w=>w.id),['A'],'закрытая, беззаконная и далёкая не считаются');
});
